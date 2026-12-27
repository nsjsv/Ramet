/* ---------- AI 移页面进回收站、从回收站恢复（Bearer，注册在 ramet-tools.ts 的 app 上，沿用它的凭证闸门） ----------
 * POST /api/ramet/pages/trash { ids }        → { ok, trashed } | { rejected }：几页（普通页、合集、合集里的行）连子页一起移入回收站
 * POST /api/ramet/pages/:id/trash            → 同上，一页（各人机器上的旧版 MCP 进程还打这个）
 * POST /api/ramet/pages/restore { ids }      → { ok, restored }：ids 是当时移进去的那几页
 * 移入回收站要用户批准：审批弹在当前页的审批条里（无超时），拒绝则不执行；没绑页面 = 没有地方弹，不能静默放行（403）。
 * 例外是外部 AI 的连接（GrantCtx.mayTrash）：授权那一刻页面上写明了它能移进回收站，点允许就是同意，逐次的确认由它自己那边弹。
 * 几页里有一页不行就都不动。恢复不破坏东西，不用批（读到过外来事件的 Genet 照样先问，guard）。 */

import type { Context, Hono } from 'hono'
import type { Pool } from 'pg'
import { GUEST_AI_READONLY, isGuestOf } from '../agents/guest-gate.js'
import type { OwnApprovals } from '../agents/own-approvals.js'
import { restorePageSubtree, TRASH_ENTRY_PREDICATE, trashPageSubtree } from '../page-trash.js'
import { scopeOf, type GrantCtx } from '../page-read.js'
import { scopeSql, type SpaceScope } from '../page-visibility.js'
import { pageIdsOf } from './collection-tools.js'
import { pageRole, writable, type PageRow } from './pages.js'
import { consentTitle, heartbeatJson, type Outcome } from './ramet-consent.js'

type Granted = { user: { id: string; role: 'admin' | 'user' }; ctx: GrantCtx }

export type TrashToolDeps = {
  pool: Pool
  granted(c: Context): Promise<Granted | null>
  writablePage(user: Granted['user'], id: string, scope?: SpaceScope): Promise<{ page: PageRow } | { status: 403 | 404; error: string }>
  guard(c: Context, g: Granted, what: string, run: () => Promise<Outcome>): Promise<Response>
  approvals(): OwnApprovals
  /** 读到过外来事件的 Genet：起因（写进同一张审批卡，不另弹一张） */
  cause(g: Granted): Promise<string | null>
  notify?: () => void
}

const PAGES_MAX = 100
/** 审批卡上最多写出几页的名字 */
const NAMES_SHOWN = 5

const SELECT_ENTRY = `SELECT p.* FROM pages p WHERE p.id = $1 AND ${TRASH_ENTRY_PREDICATE} AND ($2::text IS NULL OR ${scopeSql('p', '$2', '$3')})`

const nameOf = (page: PageRow): string => `「${page.title || '无标题'}」`

export function trashToolRoutes(app: Hono, deps: TrashToolDeps): void {
  const { pool, granted, notify } = deps

  async function trash(c: Context, raw: unknown): Promise<Response> {
    const g = await granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    const ids = pageIdsOf(raw, PAGES_MAX)
    if (!ids) return c.json({ error: `一次 1–${PAGES_MAX} 页，每页给页面 id` }, 400)
    const pages: PageRow[] = []
    for (const id of ids) {
      const found = await deps.writablePage(g.user, id, scopeOf(g.ctx))
      if (!('page' in found)) return c.json({ error: ids.length > 1 ? `page:${id}：${found.error}` : found.error }, found.status)
      pages.push(found.page)
    }
    const run = async () => ({ ok: true, trashed: (await trashPageSubtree(pool, ids, g.user.id, notify)).length })
    if (g.ctx.mayTrash) return c.json(await run())
    const { pageId } = g.ctx
    if (!pageId) return c.json({ error: '这个会话没有绑定页面，没法弹出审批，不能删除' }, 403)
    const names = pages.slice(0, NAMES_SHOWN).map(nameOf).join('、')
    const what = pages.length === 1 ? `把页面${names}移入回收站` : `把 ${names}${pages.length > NAMES_SHOWN ? ' 等' : ''} ${pages.length} 个页面移入回收站`
    const cause = await deps.cause(g)
    return heartbeatJson(c, async () => {
      const { allowed } = await deps.approvals().decide(
        { pageId, agentId: g.ctx.agentId },
        {
          title: cause ? consentTitle(cause, what) : what,
          toolCall: { kind: 'delete', title: '移入回收站', rawInput: { page: pages.map((p) => `page:${p.id}${nameOf(p)}`).join('\n') } },
          // 空间 AI 的只给叫它的人批：别的成员看得到这一页，但这是他叫的、按他的权限执行
          ...(g.ctx.space ? { only: g.user.id } : {}),
        },
        c.req.raw.signal,
      )
      return allowed ? run() : { rejected: true }
    })
  }

  app.post('/api/ramet/pages/trash', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null
    return trash(c, body?.ids)
  })
  app.post('/api/ramet/pages/:id/trash', (c) => trash(c, [c.req.param('id')]))

  app.post('/api/ramet/pages/restore', async (c) => {
    const g = await granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    const body = (await c.req.json().catch(() => null)) as { ids?: unknown } | null
    const ids = pageIdsOf(body?.ids, PAGES_MAX)
    if (!ids) return c.json({ error: `一次 1–${PAGES_MAX} 页，每页给页面 id` }, 400)
    const scope = scopeOf(g.ctx)
    for (const id of ids) {
      const page = (await pool.query<PageRow>(SELECT_ENTRY, [id, scope?.space ?? null, scope?.privateOf ?? null])).rows[0]
      const role = page ? await pageRole(pool, g.user, page) : null
      if (!page || role === null) return c.json({ error: `回收站里没有 page:${id}（跟着上级页面一起删的，要恢复那个上级页面）` }, 404)
      if (!writable(role)) return c.json({ error: 'forbidden' }, 403)
      if (await isGuestOf(pool, g.user.id, id)) return c.json({ error: GUEST_AI_READONLY }, 403)
    }
    return deps.guard(c, g, `从回收站恢复 ${ids.length} 个页面`, async () => {
      let restored = 0
      for (const id of ids) restored += (await restorePageSubtree(pool, id)).length
      notify?.()
      return { status: 200, body: { ok: true, restored } }
    })
  })
}
