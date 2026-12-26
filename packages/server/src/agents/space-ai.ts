// ---------- 空间 AI：每个空间一个、跑在中心里的 AI（身份、配置与凭证范围的唯一定义） ----------
// 与 Genet 共用同一个驱动（drivers/assistant/driver.ts 的 space 模式），差别全在「主体」：
//   - 代表空间，不代表某个人：会话属于空间（同空间的成员接着同一段对话），模型连接是空间 owner 在配置里指定的、他自己的那一套；
//   - 权限 = 空间 ∩ 叫它的人：凭证的 userId 是叫它的人（上限），凭证上另带 space（范围），中心端点两样都判；
//   - 不碰机器、不派活、没有定时器 / 自动化 / 代发评论：凭证只放行白名单里的 /api/ramet/* 端点，以后新加的端点默认被拦。
// 只有一个 catalog id，按页面所在的空间解析：chip 随页面搬到别的空间就是那个空间的 AI（那里没开就解析不出来，同未知 agent）。
// 个人空间也能开：个人空间同样能加成员一起用，开不开由 owner 决定；不开时那里照旧只有 Genet。
// 生效 = 有配置 + 连接还在且属于此刻的空间 owner（owner 删了连接、删号转交都会让它停用）。
// 别处只调这里的判定，不另写。

import type { Pool } from 'pg'
import type { ConnectionRow } from '../ai-connections.js'
import type { GrantCtx } from '../page-read.js'
import { publicAreaSql, scopeSql, type SpaceScope } from '../page-visibility.js'
import { assistantPass } from './machine-access.js'
import type { ResolvedAgent } from './manager-types.js'
import { RESERVED_AGENT_PREFIX } from './registry.js'
import type { ToolProfile } from './tool-profile.js'

export const SPACE_AI_ID = `${RESERVED_AGENT_PREFIX}space-ai`
/** 没配过名字时的显示名（也是 space_ai.name 的缺省值） */
export const SPACE_AI_DEFAULT_NAME = '空间 AI'
export const SPACE_AI_NAME_MAX = 20
/** 还没启用 / 连接没了：一轮开头现读配置读不到时的失败文案 */
export const SPACE_AI_OFF = '这个空间还没有启用 AI'
export const SPACE_AI_NO_TEAM = '空间 AI 不能带队：要几个 agent 一起做，请在对话页里选你机器上的 agent 再用 /带队'

export function isSpaceAiId(agentId: string): boolean {
  return agentId === SPACE_AI_ID
}

/** 空间 AI 的生效判定（SQL 片段，别名 s = spaces）：sc 打得上 = 生效。列表、解析、取连接都拼它，判定只有这一份 */
export const SPACE_AI_JOIN = `LEFT JOIN space_ai sa ON sa.space_id = s.id
  LEFT JOIN user_ai_connections sc ON sc.id = sa.connection_id AND sc.user_id = s.owner_id`

// 页面所在空间的空间 AI（生效的才有行）；$2 = 叫它的人，必须是那个空间的成员。
// 只在公共区的页上有：私人页是某个人的，团队共用的 AI 不碰（page-visibility.ts 的 publicAreaSql）。
// 唯一的例外是叫它的人自己和它的直接对话页（space-ai-chat.ts）：那一页在他的私人区，空间 AI 在那里回复，读写范围照旧只有公共区
const SELECT_RESOLVABLE = `SELECT s.id FROM live_pages p JOIN spaces s ON s.id = p.space_id
  JOIN space_members m ON m.space_id = s.id AND m.user_id = $2
  ${SPACE_AI_JOIN} WHERE p.id = $1 AND sc.id IS NOT NULL
  AND (${publicAreaSql('p')} OR EXISTS (SELECT 1 FROM space_ai_chats ch WHERE ch.page_id = p.id AND ch.space_id = s.id AND ch.user_id = $2))`
const SELECT_OF_PAGE = `SELECT s.id AS space_id, s.owner_id, sc.id AS connection_id, COALESCE(sa.name, '${SPACE_AI_DEFAULT_NAME}') AS name
  FROM live_pages p JOIN spaces s ON s.id = p.space_id ${SPACE_AI_JOIN} WHERE p.id = $1 AND sc.id IS NOT NULL
  AND (${publicAreaSql('p')} OR EXISTS (SELECT 1 FROM space_ai_chats ch WHERE ch.page_id = p.id AND ch.space_id = s.id))`
const SELECT_CONNECTION = `SELECT sc.id, sc.user_id, sc.name, sc.protocol, sc.base_url, sc.model, sc.key_ciphertext, sc.key_last4
  FROM spaces s ${SPACE_AI_JOIN} WHERE s.id = $1 AND sc.id IS NOT NULL`
// 名字不看生效：停用了，已有的回复块照样显示它的名字
const SELECT_NAMES = `SELECT p.id, sa.name FROM live_pages p JOIN space_ai sa ON sa.space_id = p.space_id WHERE p.id = ANY($1::text[])`
// 凭证收窄的范围：这个空间公共区里的活页

export type SpaceAi = { spaceId: string; ownerId: string; connectionId: string; name: string }

/** 这一页所在空间的空间 AI（生效的）；没配 / 连接没了 = null */
export async function spaceAiOf(pool: Pool, pageId: string): Promise<SpaceAi | null> {
  const row = (await pool.query<{ space_id: string; owner_id: string; connection_id: string; name: string }>(SELECT_OF_PAGE, [pageId])).rows[0]
  return row ? { spaceId: row.space_id, ownerId: row.owner_id, connectionId: row.connection_id, name: row.name } : null
}

/** 空间 AI 的执行目标：页面所在的空间启用了它、发起人是那个空间的成员才有，否则 null（调用方当未知 agent）。
 *  凭据同 Genet（不在任何机器上跑）；space 决定凭证的范围与驱动的会话主体 */
export async function resolveSpaceAi(pool: Pool, user: { id: string }, pageId: string): Promise<ResolvedAgent | null> {
  const row = (await pool.query<{ id: string }>(SELECT_RESOLVABLE, [pageId, user.id])).rows[0]
  return row ? { id: SPACE_AI_ID, pass: assistantPass(user), assistant: true, space: { id: row.id } } : null
}

/** 这个空间的空间 AI 此刻用的连接（还没解密）；没启用 = null。驱动每一轮开头现读 */
export async function spaceAiConnection(pool: Pool, spaceId: string): Promise<ConnectionRow | null> {
  return (await pool.query<ConnectionRow>(SELECT_CONNECTION, [spaceId])).rows[0] ?? null
}

/** 各页所在空间的空间 AI 名字（回复块抬头、署名、收件箱用）；没配过的不在结果里，调用方写缺省名 */
export async function spaceAiNames(pool: Pick<Pool, 'query'>, pageIds: string[]): Promise<Map<string, string>> {
  if (pageIds.length === 0) return new Map()
  const { rows } = await pool.query<{ id: string; name: string }>(SELECT_NAMES, [[...new Set(pageIds)]])
  return new Map(rows.map((r) => [r.id, r.name]))
}

/** 名字：trim 后 1–20 字（按码点数），否则 null */
export function normalizeSpaceAiName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const name = raw.replace(/\s+/g, ' ').trim()
  const n = [...name].length
  return n >= 1 && n <= SPACE_AI_NAME_MAX ? name : null
}

// ---------- 凭证范围 ----------

/** 给页面上的 agent 签凭证时的上下文（manager.pageReadTools）：精简档同原来；空间 AI 另带 space，并且不能叫别的 agent */
export function pageToolCtx(agent: Pick<ResolvedAgent, 'id' | 'space'>, pageId: string, profile: ToolProfile): Partial<GrantCtx> {
  const space = agent.space ? { space: agent.space.id } : {}
  if (profile === 'minimal') return { pageId, agentId: agent.id, canDispatch: false, profile: 'minimal', ...space }
  return { pageId, agentId: agent.id, canDispatch: !agent.space, ...space }
}

const READ_TOOLS = ['read_page', 'read_image', 'read_collection', 'search_pages']
const WRITE_TOOLS = ['edit_page', 'set_props', 'create_collection', 'edit_collection', 'create_page', 'move_page', 'rename_page', 'add_rows', 'order_rows', 'trash_page', 'restore_page', 'propose_memory']


/** 收窄凭证能用的 Ramet 工具（GET /api/ramet/tools）。不列 agents：空间 AI 不叫人也不派活 */
export function spaceTools(ctx: Pick<GrantCtx, 'pageId' | 'readOnly' | 'mayTrash'>, skills: boolean): string[] {
  // 要在页面上弹卡等人点的：凭证没绑页面就没有地方弹（端点照样 403）
  const nowhereToAsk = ctx.pageId ? [] : ctx.mayTrash ? ['propose_memory'] : ['trash_page', 'propose_memory']
  const writes = WRITE_TOOLS.filter((t) => !nowhereToAsk.includes(t))
  return [...READ_TOOLS, ...(ctx.readOnly ? [] : writes), ...(skills ? ['use_skill'] : [])]
}

// /api/ramet/* 的白名单（方法 + 路径）。write = 有副作用，只读凭证去掉。不在表里的一律 403：
// 派活、叫人、带队、定时器、盯页面、代发评论、「不用处理」、等任务，以及以后新加的端点
const ALLOWED: Array<{ method: string; path: RegExp; write: boolean }> = [
  { method: 'GET', path: /^\/api\/ramet\/tools$/, write: false },
  { method: 'POST', path: /^\/api\/ramet\/search$/, write: false },
  { method: 'GET', path: /^\/api\/ramet\/collections\/[^/]+$/, write: false },
  { method: 'GET', path: /^\/api\/ramet\/skills\/[^/]+(\/file)?$/, write: false },
  { method: 'POST', path: /^\/api\/ramet\/pages$/, write: true },
  { method: 'POST', path: /^\/api\/ramet\/rows\/(set|add|move)$/, write: true },
  { method: 'POST', path: /^\/api\/ramet\/collections$/, write: true },
  { method: 'POST', path: /^\/api\/ramet\/collections\/[^/]+\/schema$/, write: true },
  { method: 'POST', path: /^\/api\/ramet\/pages\/(trash|restore)$/, write: true },
  { method: 'POST', path: /^\/api\/ramet\/pages\/[^/]+\/(move|rename|trash)$/, write: true },
  { method: 'POST', path: /^\/api\/ramet\/memories\/propose$/, write: true },
]

/** 收窄过的凭证（空间 / 只读）能不能打这个端点 */
export function narrowedAllowed(method: string, path: string, readOnly: boolean): boolean {
  return ALLOWED.some((a) => a.method === method && a.path.test(path) && !(readOnly && a.write))
}

// ---------- 空间概览：空间 AI 新建会话时带在记忆后面（prompt-env.ts） ----------

/** 概览里最多列几个顶层页 */
export const OVERVIEW_MAX = 30

const SELECT_SPACE_NAME = 'SELECT name FROM spaces WHERE id = $1'
// 范围里的顶层页，按页面树的顺序（同页面列表的排序）
const SELECT_TOP_PAGES = `SELECT id, title FROM live_pages p
  WHERE ${scopeSql('p', '$1', '$2')} AND p.parent_id IS NULL AND p.kind IN ('doc', 'collection') AND p.in_page_tree
  ORDER BY p.position ASC NULLS LAST, p.created_at, p.id`

/** 「这个空间：名字；顶层页面：…」一段。空间 AI 一上来就知道这个空间有哪些东西，找东西先看它再搜；范围外的页不列 */
export async function spaceOverview(pool: Pick<Pool, 'query'>, scope: SpaceScope): Promise<string> {
  const [name, pages] = await Promise.all([
    pool.query<{ name: string }>(SELECT_SPACE_NAME, [scope.space]).then((r) => r.rows[0]?.name ?? ''),
    pool.query<{ id: string; title: string }>(SELECT_TOP_PAGES, [scope.space, scope.privateOf]).then((r) => r.rows),
  ])
  const shown = pages.slice(0, OVERVIEW_MAX).map((p) => `- ${p.title.trim() || '无标题'}（page:${p.id}）`)
  const more = pages.length > OVERVIEW_MAX ? [`…另有 ${pages.length - OVERVIEW_MAX} 个`] : []
  return [`这个空间：「${name}」`, '顶层页面：', ...(shown.length ? shown : ['（还没有）']), ...more].join('\n')
}
