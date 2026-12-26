/* ---------- 这台浏览器替每个人记着的界面状态 ----------
 * 「怎么看」的东西（开着哪个视图、展开了哪些、滚到哪、没发出去的字）都经这里进 localStorage，键带当前登录的人：
 * 同一台浏览器换个人登录，看到的是自己走的时候的样子，不是上一个人的。没登录（公开页）算单独的一个人。
 * 读写不了（隐私模式、配额满）只是记不住，不影响使用，所以错误只进控制台，不往外抛。
 * 登录之前就要用的（明暗，首帧脚本要读）和跟着设备走的（推送开关、诊断）不归这里。 */

const NOBODY = '-'
let owner = NOBODY
const ownerListeners = new Set<() => void>()

export const memoryOwner = (): string => owner

/** 这一页是给谁画的；没登录（公开页、登录页）是 null */
export const signedInAs = (): string | null => (owner === NOBODY ? null : owner)

/** 实际存的键。只有要认 storage 事件的地方才需要它 */
export const memoryKey = (key: string): string => `ramet/${owner}/${key}`

/** 以前不带用户 id 的那些键 */
const UNOWNED = /^(ramet:viewmode:|ramet:defaultAgent$|ramet:attach-layout$|ramet-edit-mode$|ramet-folds$|ramet\.(favorites|sidebar|project|collection|tree)\.)/

/** 把不带用户 id 的旧记忆交给第一个在这台浏览器登录的人：分不出是谁留下的，一台浏览器多半只有一个人用。
 *  交出去就从原处删掉，后面登录的人拿不到 */
function claimUnowned(): void {
  try {
    const keys = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '').filter((k) => UNOWNED.test(k))
    for (const key of keys) {
      const value = localStorage.getItem(key)
      if (value !== null && localStorage.getItem(memoryKey(key)) === null) localStorage.setItem(memoryKey(key), value)
      localStorage.removeItem(key)
    }
  } catch (err) {
    console.error('claim old memory failed:', err)
  }
}

/** 登录的人变了（登录、退出、会话失效）。必须早于这个人的界面第一次渲染：组件挂载时就读记忆 */
export function setMemoryOwner(uid: string | null): void {
  const next = uid ?? NOBODY
  if (next === owner) return
  owner = next
  if (uid) claimUnowned()
  ownerListeners.forEach((l) => l())
}

/** 把记忆读进内存留着的模块订这个，换人时重读 */
export function onMemoryOwner(cb: () => void): void {
  ownerListeners.add(cb)
}

export function recall(key: string): string | null {
  try {
    return localStorage.getItem(memoryKey(key))
  } catch (err) {
    console.error('read memory failed:', err)
    return null
  }
}

/** 记下；null = 忘掉 */
export function keep(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(memoryKey(key))
    else localStorage.setItem(memoryKey(key), value)
  } catch (err) {
    console.error('save memory failed:', err)
  }
}

/** 存成 JSON 数组的一组记录；内容坏了当没记过 */
export function recallList(key: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(recall(key) ?? '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}
