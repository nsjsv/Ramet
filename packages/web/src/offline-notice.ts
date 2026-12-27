/* ---------- 断线提示 ----------
 * 协同连不上时页面照样画着、字照样能打，看不出来已经和服务器断开了，要说一声；连上后自己收起。
 * 用户点叉收起的，这一次断线里不再弹。 */

import { api } from './api'
import { watchLink } from './control'
import { COPY } from './copy'
import { holdToast } from './ui/toast'

/** 断了这么久才说：刚打开页面、部署时重启服务都要连上几秒，不该每次闪一下 */
const GRACE_MS = 5000

export function installOfflineNotice(): void {
  let wait: ReturnType<typeof setTimeout> | undefined
  let close: (() => void) | undefined
  watchLink((down) => {
    clearTimeout(wait)
    close?.()
    close = undefined
    if (!down) return
    wait = setTimeout(() => {
      close = holdToast(COPY.offline)
      // 登录失效时连接也是一直被拒，那就不是断线：问一次自己是谁，401 会走全局处理回登录页。
      // 别的失败不用管：问不到正是上面在说的事
      api.me().catch(() => undefined)
    }, GRACE_MS)
  })
}
