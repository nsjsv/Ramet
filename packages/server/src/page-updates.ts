/* ---------- 更新流水：GET /api/pages/:id/updates ----------
 * 一条更新 = 版本链上相邻两版的块级差异，读的时候现算，不另存。
 * 一页的流水不只是它自己的版本：看板画在这一页上，卡片却各是一页，各有各的版本链。所以范围是这一页、
 * 嵌在它正文里的合集、这些合集的行（这一页自己是合集时就是它的行），删掉的行也在内，才看得到是谁删的。
 * 每一页只回放要列的那几版各自往前到检查点的那一段（一版 ≤ CHECKPOINT_EVERY 行），与历史长度、行数都无关。 */

import type { Pool } from 'pg'
import * as Y from 'yjs'
import { summarizeChange, summaryState, SUMMARY_ITEM_LIMIT, TRASH_SUMMARY, type SummaryItem, type SummaryState } from './updates.js'

export type UpdateEntry = {
  id: string
  /** 改的是哪一页：请求的这一页，或它的合集 / 合集里的一行 */
  page_id: string
  /** 改的是合集里的一行时，那个合集：属性按它的定义显示 */
  collection_id: string | null
  title: string
  origin: string
  created_at: string
  /** 未知编辑者为 null */
  author_id: string | null
  author_username: string | null
  actor: 'user' | 'agent'
  /** actor = agent 时展示名看它，不看用户名 */
  actor_agent: string | null
  /** 截 SUMMARY_ITEM_LIMIT 项，summary_total 记截断前项数 */
  summary: SummaryItem[]
  summary_total: number
}

type Picked = Omit<UpdateEntry, 'summary' | 'summary_total' | 'actor'> & { actor: string; kind: string; trashed: boolean }

// $1 页面，$2 只要谁的（null = 所有人），$3 游标（上一页最后一条的 created_at），$4 条数。
// 每页各取最新的 $4 条再合起来排：走 (page_id, created_at) 索引，行再多也不用翻整张版本表。
// 别的页用现在的名字（要认得出是哪张卡片：刚建好时多半还没起名），这一页自己用那个版本的
const SELECT_ENTRIES = `WITH own AS (
    SELECT p.id, p.kind, p.title, (SELECT c.id FROM pages c WHERE c.id = p.parent_id AND c.kind = 'collection') AS collection_id
    FROM pages p WHERE p.id = $1
    UNION ALL
    SELECT c.id, c.kind, c.title, NULL FROM live_pages c JOIN collections k ON k.page_id = c.id WHERE c.parent_id = $1 AND k.inline
  ), scope AS (
    SELECT * FROM own
    UNION ALL
    SELECT r.id, r.kind, r.title, r.parent_id FROM pages r JOIN own ON own.id = r.parent_id AND own.kind = 'collection'
  ), entry AS (
    SELECT s.id, q.id AS page_id, q.kind, q.collection_id, CASE WHEN q.id = $1 THEN s.title ELSE q.title END AS title, s.origin, s.created_at, s.author_id, s.actor, s.actor_agent, false AS trashed
    FROM scope q CROSS JOIN LATERAL (
      SELECT v.* FROM page_snapshots v
      WHERE v.page_id = q.id AND ($2::text IS NULL OR v.author_id = $2) AND ($3::text IS NULL OR v.created_at < $3)
      ORDER BY v.created_at DESC, v.id DESC LIMIT $4
    ) s
    UNION ALL
    SELECT 'trash:' || p.id, p.id, q.kind, q.collection_id, p.title, 'auto', p.deleted_at, p.deleted_by, 'user', NULL, true
    FROM scope q JOIN pages p ON p.id = q.id
    WHERE p.deleted_at IS NOT NULL AND ($2::text IS NULL OR p.deleted_by = $2) AND ($3::text IS NULL OR p.deleted_at < $3)
  )
  SELECT e.*, u.username AS author_username FROM entry e LEFT JOIN users u ON u.id = e.author_id
  ORDER BY e.created_at DESC, e.id DESC LIMIT $4`

// 每个要列的版本往前到最近一个检查点的那一段（不含检查点就是它自己时：前一版也要有，才比得出差异）。
// 前面没有检查点 = 它是链首，没有前一版
const SELECT_REPLAY = `WITH want AS (
    SELECT DISTINCT s.id FROM unnest($1::text[], $2::text[]) e(page_id, at)
    JOIN page_snapshots s ON s.page_id = e.page_id AND s.created_at <= e.at
      AND s.created_at >= COALESCE((SELECT max(b.created_at) FROM page_snapshots b
        WHERE b.page_id = e.page_id AND b.is_base AND b.created_at < e.at), e.at)
  )
  SELECT s.id, s.page_id, s.title, s.data FROM want JOIN page_snapshots s USING (id)
  ORDER BY s.page_id, s.created_at, s.id`

/** author：只要这个人的（他让 AI 改的也算他的）；null = 所有人 */
export async function readUpdates(pool: Pool, pageId: string, author: string | null, page: { limit: number; before: string | null }): Promise<UpdateEntry[]> {
  const picked = (await pool.query<Picked>(SELECT_ENTRIES, [pageId, author, page.before, page.limit])).rows
  const versions = new Map(picked.filter((e) => !e.trashed).map((e) => [e.id, e]))
  const summaries = new Map<string, SummaryItem[]>()
  const chain = (
    await pool.query<{ id: string; page_id: string; title: string; data: Buffer }>(SELECT_REPLAY, [
      [...versions.values()].map((e) => e.page_id),
      [...versions.values()].map((e) => e.created_at),
    ])
  ).rows
  let doc = new Y.Doc()
  let prev: SummaryState | null = null
  for (const [i, row] of chain.entries()) {
    if (row.page_id !== chain[i - 1]?.page_id) {
      doc = new Y.Doc()
      prev = null
    }
    // 两段之间可以有没取的版本：后一段从检查点（全量）起，接着应用就是对的
    Y.applyUpdate(doc, row.data)
    const entry = versions.get(row.id)
    const next = chain[i + 1]
    // 只有要列的版本和它的前一版才摘状态，其余只是路过
    if (!entry && !(next && versions.has(next.id) && next.page_id === row.page_id)) continue
    const cur = summaryState(doc, row.title, (entry ?? versions.get(next!.id)!).kind === 'collection')
    if (entry) summaries.set(row.id, summarizeChange(prev, cur))
    prev = cur
  }
  return picked.map(({ kind: _kind, trashed, actor, ...entry }) => {
    const summary = trashed ? TRASH_SUMMARY : summaries.get(entry.id)!
    return {
      ...entry,
      actor: actor === 'agent' ? 'agent' : 'user',
      actor_agent: actor === 'agent' ? entry.actor_agent : null,
      summary: summary.slice(0, SUMMARY_ITEM_LIMIT),
      summary_total: summary.length,
    }
  })
}
