/* ---------- agent 读写合集的中心端点（Bearer，注册在 ramet-tools.ts 的 app 上，沿用它的凭证闸门与挂载位置） ----------
 * GET  /api/ramet/collections/:id?view=&where=&sort=&query=&cursor=&limit= → 属性定义、视图清单与一段行，值都已写成文字（collections/ai-read.ts）；
 *      where / sort 是 JSON 列表（写法见 collections/ai-query.ts），query 是关键词
 * POST /api/ramet/rows/set { rowIds, props?, title? } 或 { rows: [{ rowId, props?, title? }] } → { count, collection }：改一个合集里若干行，
 *      前一种几行填同样的值（title 只能改一行），后一种各填各的
 * POST /api/ramet/rows/add { collectionId, rows: [{ title, text?, props? }] } → { ids, collection }：排在末尾，按给的先后
 * POST /api/ramet/rows/move { rowIds, after } → { count, collection }：按给的先后排到 after 后面（null = 最前）
 * POST /api/ramet/collections { title, parentId?, ops? } → { id, title, parentId, changes }：建一个整页合集（父页同 create_page，只能是普通页）
 * POST /api/ramet/collections/:id/schema { ops } → { changes }：改属性 / 选项 / 视图 / 合集名（ops 的写法与演练见 collections/ai-schema.ts）
 * create_page 的父页是合集时与 rows/add 同走 rowsCreator（ramet-tools.ts 调）：与界面建行同一条 insertRow（排在末尾、取号、副本同事务）。
 * 闸门同合集的 REST（collectionGate）：不存在 / 不是合集 / 非成员 / 在回收站同一个 404，写要可写（viewer 403）；
 * 空间 AI 的凭证碰到别的空间的合集也是这个 404。精简档在 ramet-tools.ts 的闸门里就 403 了；空间 AI 白名单里读是读、写是写。
 * 写值先整批换算、校验（collections/ai-write.ts → write-row.ts 的 readSet），有一个不行就一行都不写；写进行文档记给 agent（同 edit_page）。
 * 写有副作用：读到过外来事件的 Genet 先问主人（guard）。时间（创建时间、公式里的 TODAY()）按发起这一轮的用户的时区。 */

import { GUEST_AI_READONLY, isGuestOf } from '../agents/guest-gate.js'
import type { Context, Hono } from 'hono'
import type { Pool } from 'pg'
import type * as Y from 'yjs'
import { readCollectionForAi } from '../collections/ai-read.js'
import { AiQueryError } from '../collections/ai-query.js'
import { aiSet, aiWriteError } from '../collections/ai-write.js'
import { applyPlan, planNewCollection, planOps, scratchOf } from '../collections/ai-schema.js'
import { newCollectionDoc } from '../collections/init-doc.js'
import { randomUUID } from 'node:crypto'
import type { Projector } from '../collections/projector.js'
import { createCollection, memberRow, placeRows, readSchema, type CollectionPage } from '../collections/store.js'
import { insertRow, isRecord, readSet, writeRow, type RowWriteDeps } from '../collections/write-row.js'
import { loadDocForRead, type DocWriter } from '../collab.js'
import { pageInScope, type SpaceScope } from '../page-visibility.js'
import { parseNew } from '../page-write.js'
import { tzOffset, userTimeZone } from '../triggers/store.js'
import { collectionGate } from './collections.js'
import type { Outcome } from './ramet-consent.js'

type User = { id: string; role: string }

export type CollectionToolDeps = {
  pool: Pool
  getLiveDoc?: (docName: string) => Y.Doc | undefined
  /** 写行文档（collab.ts 的 DocWriter）与副本落库；不给 = 写端点 503 */
  write?: DocWriter
  projector?: Pick<Projector, 'flushRow' | 'reset'>
  /** Bearer → 发起的用户 + 凭证收窄到的范围 + 有副作用时的审批（ramet-consent.ts）+ 新建东西放在哪（同 create_page：
   *  给了父页要可写且同空间，缺省 = 当前页下，没绑页面 = 空间顶层）；坏凭证 = null */
  granted(c: Context): Promise<{
    user: User
    scope?: SpaceScope
    guard(what: string, run: () => Promise<Outcome>): Promise<Response>
    parent(raw: unknown): Promise<{ spaceId: string; parentId: string | null; privateOwner: string | null } | { status: 400 | 403 | 404; error: string }>
  } | null>
  /** 行改了名、多了行：页面列表变了，广播 changed */
  notify?: () => void
  /** 合集里新增了行（交给自动化，不等它） */
  created?: (collectionId: string, rowIds: string[], userId: string) => void
}

/** 一次最多动多少行（逐行写文档，同集合 REST 的批量改值） */
const ROWS_MAX = 100

type Gate = { collection: CollectionPage } | { status: 403 | 404; error: string }

/** 合集闸门 + 凭证的范围：范围外与不存在同一个 404 */
async function gateFor(pool: Pool, user: User, scope: SpaceScope | undefined, id: string, need: 'read' | 'write'): Promise<Gate> {
  const gate = await collectionGate(pool, user, id, need)
  if (!gate.ok) return gate.status === 403 ? { status: 403, error: '你在这个合集里只能看，不能改' } : { status: 404, error: '没有这个合集' }
  if (scope && !(await pageInScope(pool, id, scope))) return { status: 404, error: '没有这个合集' }
  if (need === 'write' && (await isGuestOf(pool, user.id, id))) return { status: 403, error: GUEST_AI_READONLY }
  return { collection: gate.collection }
}

function rowDeps(deps: CollectionToolDeps): RowWriteDeps | null {
  if (!deps.write || !deps.projector) return null
  return { pool: deps.pool, write: deps.write, getLiveDoc: deps.getLiveDoc ?? (() => undefined), projector: deps.projector }
}

/** 换算 + 校验一份 props（不写）：可以写 = set，不行 = 人话的原因 */
async function checkedSet(deps: RowWriteDeps, collection: CollectionPage, props: unknown): Promise<{ set: Record<string, unknown> } | { error: string }> {
  const schema = await readSchema(deps.pool, collection.id, deps.getLiveDoc)
  const mapped = await aiSet(deps.pool, collection, schema, props)
  if (!mapped.ok) return { error: mapped.error }
  const checked = await readSet(deps, mapped.set, schema, collection)
  return checked.ok ? { set: mapped.set } : { error: aiWriteError(checked.error, schema) }
}

type NewRow = { title: string; text?: string; props?: unknown }

/** 建几行：先判闸门、换算校验每一行的 props（不写，有一行不对就都不建），返回真正建行的 create（调用方放进审批里）。
 *  create 按给的先后建、返回新行 id；合集在这期间进了回收站 = 只有已经建好的那几行 */
export function rowsCreator(deps: CollectionToolDeps) {
  return async (
    user: User,
    scope: SpaceScope | undefined,
    collectionId: string,
    rows: NewRow[],
  ): Promise<{ status: 400 | 403 | 404 | 503; error: string } | { collection: CollectionPage; create(): Promise<string[]> }> => {
    const write = rowDeps(deps)
    if (!write) return { status: 503, error: '没有文档写入通道' }
    const gate = await gateFor(deps.pool, user, scope, collectionId, 'write')
    if (!('collection' in gate)) return gate
    const { collection } = gate
    const ready: Array<{ title: string; blocks: ReturnType<typeof parseNew>; set?: Record<string, unknown> }> = []
    for (const [i, row] of rows.entries()) {
      const checked = row.props === undefined ? { set: undefined } : await checkedSet(write, collection, row.props)
      if ('error' in checked) return { status: 400, error: rows.length > 1 ? `第 ${i + 1} 行「${row.title}」：${checked.error}` : checked.error }
      ready.push({ title: row.title, blocks: row.text ? parseNew(row.text) : [], ...(checked.set ? { set: checked.set } : {}) })
    }
    return {
      collection,
      create: async () => {
        const ids: string[] = []
        for (const row of ready) {
          const created = await insertRow(write, user, collection, { ...row, after: null, before: null, as: 'agent' })
          if (!created) break
          // 校验过了才建，这里还失败只可能是校验之后合集定义又变了
          if (created === 'taken' || !created.ok) throw new Error(created === 'taken' ? '行 id 冲突了' : aiWriteError(created.error, await readSchema(deps.pool, collection.id, deps.getLiveDoc)))
          ids.push(created.id)
        }
        if (ids.length > 0) {
          deps.created?.(collection.id, ids, user.id)
          deps.notify?.()
        }
        return ids
      },
    }
  }
}

const BAD = Symbol('bad json')

/** 查询串里的 JSON 参数（where / sort）：没给 = undefined，解析不了 = BAD */
function jsonParam(raw: string | undefined): unknown {
  if (raw === undefined || raw === '') return undefined
  try {
    return JSON.parse(raw) as unknown
  } catch {
    return BAD
  }
}

/** 页面 / 行 id 的列表：收正文和工具输出里的 page:<id>「标题」、collection:<id>；空的、超过 max 个的 = null */
export function pageIdsOf(raw: unknown, max: number): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max || !raw.every((x) => typeof x === 'string' && x.trim())) return null
  return [...new Set((raw as string[]).map((x) => x.trim().replace(/^(page|collection):/, '').replace(/[「#].*$/, '')))]
}

type RowEdit = { id: string; props?: unknown; title?: string }

/** rows/set 的两种写法 → 每行改什么；写得不对 = 原因 */
function rowEdits(body: Record<string, unknown>): RowEdit[] | { error: string } {
  const each = body.rows !== undefined
  const raw = each ? body.rows : Array.isArray(body.rowIds) ? body.rowIds.map((rowId: unknown) => ({ rowId, props: body.props, title: body.title })) : null
  if (!Array.isArray(raw) || !raw.every(isRecord)) return { error: '要给 rowIds（几行填同样的值）或 rows（[{ rowId, props?, title? }]，各填各的）' }
  const ids = pageIdsOf(raw.map((row) => row.rowId), ROWS_MAX)
  if (!ids) return { error: `一次改 1–${ROWS_MAX} 行，每行给行 id` }
  if (ids.length < raw.length && each) return { error: 'rows 里同一行写了两次' }
  if (!each && body.title !== undefined && ids.length > 1) return { error: 'title 一次只能改一行；几行各改各的用 rows' }
  const edits: RowEdit[] = []
  for (const [i, id] of ids.entries()) {
    const { props, title } = raw[i]!
    if (title !== undefined && typeof title !== 'string') return { error: 'title 要是文字' }
    if (props === undefined && title === undefined) return { error: '要给 props 或 title' }
    edits.push({ id, ...(props !== undefined ? { props } : {}), ...(title !== undefined ? { title: title.replace(/\s+/g, ' ').trim() } : {}) })
  }
  return edits
}

export function collectionToolRoutes(app: Hono, deps: CollectionToolDeps): void {
  const { pool } = deps
  const createRows = rowsCreator(deps)

  /** 几行都是同一个合集的活行、能改 → 那个合集；不在合集里的与不存在同一个 404 */
  async function collectionOf(g: { user: User; scope?: SpaceScope }, ids: string[]): Promise<{ collection: CollectionPage } | { status: 400 | 403 | 404; error: string }> {
    let collectionId = ''
    for (const id of ids) {
      const found = await memberRow(pool, id)
      if (!found) return { status: 404, error: `没有这一行：page:${id}（不存在，或者不是合集里的行）` }
      if (collectionId && found.collectionId !== collectionId) return { status: 400, error: '这些行不在同一个合集里，分开改' }
      collectionId = found.collectionId
    }
    return gateFor(pool, g.user, g.scope, collectionId, 'write')
  }

  app.get('/api/ramet/collections/:id', async (c) => {
    const g = await deps.granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    const gate = await gateFor(pool, g.user, g.scope, c.req.param('id'), 'read')
    if (!('collection' in gate)) return c.json({ error: gate.error }, gate.status)
    const offset = tzOffset(await userTimeZone(pool, g.user.id), new Date())
    const where = jsonParam(c.req.query('where'))
    const sort = jsonParam(c.req.query('sort'))
    if (where === BAD || sort === BAD) return c.json({ error: 'where / sort 要是 JSON 列表' }, 400)
    try {
      const read = await readCollectionForAi(pool, deps.getLiveDoc, gate.collection, {
        view: c.req.query('view'),
        where,
        sort,
        query: c.req.query('query'),
        cursor: c.req.query('cursor') ?? null,
        limit: c.req.query('limit') ?? null,
        tzOffset: offset,
      })
      return c.json(read)
    } catch (err) {
      if (err instanceof AiQueryError) return c.json({ error: err.message }, 400)
      throw err
    }
  })

  app.post('/api/ramet/rows/set', async (c) => {
    const g = await deps.granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    const write = rowDeps(deps)
    if (!write) return c.json({ error: '没有文档写入通道' }, 503)
    const body: unknown = await c.req.json().catch(() => null)
    if (!isRecord(body)) return c.json({ error: '要给 rowIds 或 rows' }, 400)
    const edits = rowEdits(body)
    if ('error' in edits) return c.json({ error: edits.error }, 400)
    const gate = await collectionOf(g, edits.map((e) => e.id))
    if (!('collection' in gate)) return c.json({ error: gate.error }, gate.status)
    const { collection } = gate
    // 全部换算校验完才动手；几行填同样的值时只算一次
    const sets = new Map<unknown, Record<string, unknown>>()
    for (const { id, props } of edits) {
      if (props === undefined || sets.has(props)) continue
      const checked = await checkedSet(write, collection, props)
      if ('error' in checked) return c.json({ error: body.rows ? `page:${id}：${checked.error}` : checked.error }, 400)
      sets.set(props, checked.set)
    }
    const titled = edits.some((e) => e.title !== undefined)
    return g.guard(`改合集「${collection.title || '无标题'}」里 ${edits.length} 行${titled ? '的标题和属性' : '的属性'}`, async () => {
      for (const [count, { id, props, title }] of edits.entries()) {
        const set = sets.get(props)
        const written = await writeRow(write, g.user, collection, id, { ...(set ? { set } : {}), ...(title !== undefined ? { title } : {}), as: 'agent' })
        if (written.ok) continue
        const schema = await readSchema(pool, collection.id, deps.getLiveDoc)
        return { status: 400, body: { error: `${aiWriteError(written.error, schema)}（已改了前 ${count} 行）` } }
      }
      if (titled) deps.notify?.()
      return { status: 200, body: { count: edits.length, collection: { id: collection.id, title: collection.title } } }
    })
  })

  app.post('/api/ramet/rows/add', async (c) => {
    const g = await deps.granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    const body: unknown = await c.req.json().catch(() => null)
    const [collectionId] = (isRecord(body) && pageIdsOf([body.collectionId], 1)) || []
    if (!isRecord(body) || !collectionId) return c.json({ error: '要给 { collectionId, rows }' }, 400)
    if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > ROWS_MAX) return c.json({ error: `rows 一次 1–${ROWS_MAX} 行` }, 400)
    const rows: NewRow[] = []
    for (const [i, row] of (body.rows as unknown[]).entries()) {
      const title = isRecord(row) && typeof row.title === 'string' ? row.title.replace(/\s+/g, ' ').trim() : ''
      if (!isRecord(row) || !title) return c.json({ error: `第 ${i + 1} 行要有 title` }, 400)
      rows.push({ title, props: row.props, ...(typeof row.text === 'string' ? { text: row.text.trim() } : {}) })
    }
    const made = await createRows(g.user, g.scope, collectionId, rows)
    if ('error' in made) return c.json({ error: made.error }, made.status)
    const { collection } = made
    return g.guard(`在合集「${collection.title || '无标题'}」里新建 ${rows.length} 行`, async () => {
      const ids = await made.create()
      if (ids.length === 0) return { status: 404, body: { error: '没有这个合集' } }
      return { status: 200, body: { ids, collection: { id: collection.id, title: collection.title } } }
    })
  })

  app.post('/api/ramet/rows/move', async (c) => {
    const g = await deps.granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    const { projector } = deps
    if (!projector) return c.json({ error: '没有文档写入通道' }, 503)
    const body: unknown = await c.req.json().catch(() => null)
    const ids = isRecord(body) ? pageIdsOf(body.rowIds, ROWS_MAX) : null
    if (!isRecord(body) || !ids) return c.json({ error: `要给 { rowIds, after }，一次排 1–${ROWS_MAX} 行` }, 400)
    const after = body.after === null ? null : pageIdsOf([body.after], 1)?.[0]
    if (after === undefined) return c.json({ error: 'after 填排在哪一行后面（行 id），排到最前填 null' }, 400)
    const gate = await collectionOf(g, ids)
    if (!('collection' in gate)) return c.json({ error: gate.error }, gate.status)
    const { collection } = gate
    return g.guard(`排合集「${collection.title || '无标题'}」里 ${ids.length} 行的顺序`, async () => {
      if (!(await placeRows(pool, collection.id, ids, after))) return { status: 400, body: { error: 'after 要是这个合集里别的一行' } }
      projector.reset(collection.id)
      return { status: 200, body: { count: ids.length, collection: { id: collection.id, title: collection.title } } }
    })
  })

  app.post('/api/ramet/collections', async (c) => {
    const g = await deps.granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    if (!deps.write) return c.json({ error: '没有文档写入通道' }, 503)
    const write = deps.write
    const body: unknown = await c.req.json().catch(() => null)
    if (!isRecord(body)) return c.json({ error: '要给 { title, parentId?, ops? }' }, 400)
    const title = typeof body.title === 'string' ? body.title.replace(/\s+/g, ' ').trim() : ''
    if (!title) return c.json({ error: '合集要有名字（title）' }, 400)
    const where = await g.parent(body.parentId)
    if ('error' in where) return c.json({ error: where.error }, where.status)
    // 合集只能挂在普通页下（挂在合集 / 过程页 / skill 页下，侧栏和视图里都找不到它），同建合集的 REST
    if (where.parentId && !(await pool.query("SELECT 1 FROM live_pages WHERE id = $1 AND kind = 'doc'", [where.parentId])).rowCount) {
      return c.json({ error: '合集只能建在普通页面下' }, 400)
    }
    const id = randomUUID()
    const doc = newCollectionDoc(title)
    const collection: CollectionPage = { id, space_id: where.spaceId, title }
    let plan
    try {
      plan = await planNewCollection({ pool, getLiveDoc: deps.getLiveDoc, user: g.user, collection }, doc, body.ops)
    } catch (err) {
      if (err instanceof AiQueryError) return c.json({ error: err.message }, 400)
      throw err
    }
    return g.guard(`新建合集「${title}」`, async () => {
      if (!(await createCollection(pool, { id, spaceId: where.spaceId, parentId: where.parentId, ownerId: g.user.id, inline: false, title, doc, privateOwner: where.privateOwner }))) {
        return { status: 409, body: { error: '合集 id 冲突了，再试一次' } }
      }
      // 本合集的结构已经演练进 doc 里一起写下去了，这里只补对方合集的反向关联
      await applyPlan({ pool, write }, g.user, id, plan, true)
      deps.notify?.()
      return { status: 200, body: { id, title, parentId: where.parentId, changes: plan.changes } }
    })
  })

  app.post('/api/ramet/collections/:id/schema', async (c) => {
    const g = await deps.granted(c)
    if (!g) return c.json({ error: 'unauthorized' }, 401)
    if (!deps.write) return c.json({ error: '没有文档写入通道' }, 503)
    const write = deps.write
    const gate = await gateFor(pool, g.user, g.scope, c.req.param('id'), 'write')
    if (!('collection' in gate)) return c.json({ error: gate.error }, gate.status)
    const body: unknown = await c.req.json().catch(() => null)
    if (!isRecord(body)) return c.json({ error: '要给 { ops }' }, 400)
    const scratch = scratchOf(await loadDocForRead(pool, `page:${gate.collection.id}`, deps.getLiveDoc))
    let plan
    try {
      plan = await planOps({ pool, getLiveDoc: deps.getLiveDoc, user: g.user, collection: gate.collection }, scratch, body.ops)
    } catch (err) {
      if (err instanceof AiQueryError) return c.json({ error: err.message }, 400)
      throw err
    }
    return g.guard(`改合集「${gate.collection.title || '无标题'}」的结构`, async () => {
      await applyPlan({ pool, write }, g.user, gate.collection.id, plan)
      if (plan.title !== undefined) deps.notify?.()
      return { status: 200, body: { changes: plan.changes } }
    })
  })
}
