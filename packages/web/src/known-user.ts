/* ---------- 上次登录的是谁 ----------
 * 打开网站时先按他把界面画出来（页面列表、正文本机都有），同时去问服务端；会话已经失效的话，任何一个 401 都会回到登录页。
 * 少等一趟来回。只有界面用它：能看什么、能做什么全由服务端判。 */
import type { User } from './api'

const KEY = 'ramet_me'

export function knownUser(): User | null {
  try {
    const user = JSON.parse(localStorage.getItem(KEY) ?? 'null') as User | null
    return typeof user?.id === 'string' ? user : null
  } catch {
    return null // 存的内容坏了 / 隐私模式：照旧先问服务端
  }
}

/** 等着改密码的不记：他只能看到改密页 */
export function rememberUser(user: User | null): void {
  try {
    if (user && !user.must_change_password) localStorage.setItem(KEY, JSON.stringify(user))
    else localStorage.removeItem(KEY)
  } catch (err) {
    console.error('save known user failed:', err)
  }
}
