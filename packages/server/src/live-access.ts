// ---------- 开着的连接跟着权限走 ----------
// 协同文档、AI 事件流、网页终端都是长连接，能不能看、能不能写只在连上那一刻判过。之后人被移出空间、降成只读、页面挪进私人区、
// 分享收回、账号删掉、改了密码、退出登录，旧连接都还在。所以每次权限可能变了（页面树变更的广播、会话作废），把所有开着的连接
// 重新判一遍：会话没了的断整条，页看不到了的断那一页，只读 / 可写变了的断开让它按新的档位重连。
// 只有这一处：改权限的地方不用各自记得去断谁。每分钟再跑一次，管到点过期的会话和跑失败的那次。
// AI 写文档用的机器人连接不在里面：它的寿命就是那一轮运行，和发起的人关没关浏览器、退没退登录无关。

import type { Pool } from 'pg'
import { pageRoleSql, type PageRole } from './page-visibility.js'
import { sessionAliveSql } from './session.js'

export type LiveLink = {
  /** 哪次登录（session.ts 的 sessionOf） */
  session: string
  userId: string
  /** 连的是哪一页；null = 不跟着某一页（整条协同连接） */
  pageId: string | null
  /** 连上时定的只读；没有 = 这种连接不分读写 */
  readOnly?: boolean
  drop(): void
}

const CHECK = `SELECT
    EXISTS (SELECT 1 FROM sessions s WHERE s.token = l.session AND s.user_id = l.user_id AND ${sessionAliveSql('s')}) AS alive,
    (SELECT ${pageRoleSql('p', 'l.user_id')} FROM live_pages p WHERE p.id = l.page_id) AS role
  FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS l(session, user_id, page_id, n) ORDER BY l.n`

export class LiveAccess {
  private tracked = new Set<LiveLink>()
  private running: Promise<void> | null = null
  private again = false

  /** docs：协同文档的连接由 Hocuspocus 管着，要的时候现列 */
  constructor(
    private pool: Pool,
    private docs: () => LiveLink[],
  ) {}

  /** 登记一条连接，返回的函数在它自己关掉时调 */
  track(link: LiveLink): () => void {
    this.tracked.add(link)
    return () => this.tracked.delete(link)
  }

  /** 全部重判一遍。正在判的时候又变了，判完再来一遍：前一遍可能是在变之前查的 */
  recheck(): Promise<void> {
    if (this.running) {
      this.again = true
      return this.running
    }
    this.running = (async () => {
      do {
        this.again = false
        await this.check()
      } while (this.again)
    })()
      .catch((err: unknown) => console.error('[live-access] 重判开着的连接失败，一分钟内会再判', err))
      .finally(() => {
        this.running = null
      })
    return this.running
  }

  private async check(): Promise<void> {
    const links = [...this.tracked, ...this.docs()]
    if (links.length === 0) return
    const { rows } = await this.pool.query<{ alive: boolean; role: PageRole | null }>(CHECK, [links.map((l) => l.session), links.map((l) => l.userId), links.map((l) => l.pageId)])
    for (const [i, link] of links.entries()) {
      const { alive, role } = rows[i]!
      const samePower = link.readOnly === undefined || link.readOnly === (role === 'viewer')
      if (!alive || (link.pageId !== null && (role === null || !samePower))) link.drop()
    }
  }
}
