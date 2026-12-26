// 本机最近打开的页面（`@` 大菜单的「最近」分组）。页面表没有「最近编辑」时间，这里记这台浏览器最近打开过哪些页
// （Shell 换页时记一笔），键带用户 id：同一台浏览器换个人登录，看不到上一个人开过什么。
// 丢了（隐私模式 / 清站点数据）菜单只是少一组「最近」，所以读写都 try/catch、不进服务端。

const keyOf = (uid: string): string => `ramet:recent-pages:${uid}`
const MAX = 20

/** 最近打开的页面 id，新的在前 */
export function recentPageIds(uid: string): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(keyOf(uid)) ?? '[]')
    return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** 记一次打开：挪到最前，去重，截到 MAX */
export function recordRecentPage(uid: string, pageId: string): void {
  const before = recentPageIds(uid)
  if (before[0] === pageId) return
  const next = [pageId, ...before.filter((id) => id !== pageId)].slice(0, MAX)
  try {
    localStorage.setItem(keyOf(uid), JSON.stringify(next))
  } catch {
    // 存不下就算了：只影响「最近」分组
  }
}
