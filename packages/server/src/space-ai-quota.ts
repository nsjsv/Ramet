// ---------- 空间 AI 的成员额度 ----------
// 成员叫空间 AI 花的是空间 owner 的模型连接，所以 owner 能给成员设每月可用的 token。口径、月界、生效额度只在这里定义：
//   - 计入额度 = input + output + cache write（cache read 不计：各家只收原价的零头，算进去长对话会被虚高的数字吃光额度）；
//   - 月界按 owner 的时区，每月 1 号 0 点清零；
//   - 生效额度 = 单独设（space_ai_quotas 有行，quota NULL = 单独设成不限）→ 缺省（space_ai.member_quota，NULL = 不限）；owner 恒不限。
// 已用从 ai_usage 现算（只有一轮结束时记账的流水），正在跑的那一轮由驱动自己累计（drivers/assistant/driver.ts）。

import type { Pool } from 'pg'
import { userTimeZone } from './triggers/store.js'

/** 额度上限（token）：再大就当填错了 */
export const QUOTA_MAX = 1_000_000_000_000

/** limit = null：不限（owner、或没设额度） */
export type Budget = { limit: null } | { limit: number; used: number; resetsAt: string }

/** 单独设：none = 没单独设（用缺省）；null = 单独设成不限 */
export type Override = 'none' | number | null

export type MemberQuota = { userId: string; name: string; role: string; override: Override; limit: number | null; used: number }
export type QuotaView = { memberQuota: number | null; timeZone: string; resetsAt: string; members: MemberQuota[] }

/** 计入额度的 token（唯一口径） */
export function countedTokens(u: { input: number; output: number; cacheWrite: number }): number {
  return u.input + u.output + u.cacheWrite
}

/** 额度的写法：1..QUOTA_MAX 的整数，或 null（不限）；别的 = undefined（调用方回 400） */
export function parseQuota(raw: unknown): number | null | undefined {
  if (raw === null) return null
  return typeof raw === 'number' && Number.isInteger(raw) && raw >= 1 && raw <= QUOTA_MAX ? raw : undefined
}

// $tz = owner 的时区：本月 1 号 0 点 / 下月 1 号 0 点
const MONTH_START = `(date_trunc('month', now() AT TIME ZONE $tz) AT TIME ZONE $tz)`
const NEXT_MONTH = `((date_trunc('month', now() AT TIME ZONE $tz) + interval '1 month') AT TIME ZONE $tz)`
const at = (sql: string, n: number): string => sql.replaceAll('$tz', `$${n}`)

// BIGINT 经 pg 驱动是字符串：一律转 float8；timestamptz 由驱动转成 Date
const SELECT_MEMBER = `SELECT s.owner_id, sa.member_quota::float8 AS member_quota, q.user_id IS NOT NULL AS has_own, q.quota::float8 AS quota
  FROM spaces s JOIN space_members m ON m.space_id = s.id AND m.user_id = $2
  LEFT JOIN space_ai sa ON sa.space_id = s.id
  LEFT JOIN space_ai_quotas q ON q.space_id = s.id AND q.user_id = $2
  WHERE s.id = $1`
const SELECT_USED = `SELECT coalesce(sum(input + output + cache_write), 0)::float8 AS used, ${at(NEXT_MONTH, 3)} AS resets_at
  FROM ai_usage WHERE space_id = $1 AND source = 'space_ai' AND actor_id = $2 AND at >= ${at(MONTH_START, 3)}`
const SELECT_SPACE = `SELECT s.owner_id, sa.member_quota::float8 AS member_quota FROM spaces s LEFT JOIN space_ai sa ON sa.space_id = s.id WHERE s.id = $1`
const SELECT_MEMBERS = `SELECT m.user_id, us.username, m.role, q.user_id IS NOT NULL AS has_own, q.quota::float8 AS quota, coalesce(u.used, 0)::float8 AS used
  FROM space_members m JOIN users us ON us.id = m.user_id
  LEFT JOIN space_ai_quotas q ON q.space_id = m.space_id AND q.user_id = m.user_id
  LEFT JOIN (SELECT actor_id, sum(input + output + cache_write) AS used FROM ai_usage
    WHERE space_id = $1 AND source = 'space_ai' AND at >= ${at(MONTH_START, 2)} GROUP BY actor_id) u ON u.actor_id = m.user_id
  WHERE m.space_id = $1 AND m.user_id <> $3
  ORDER BY coalesce(u.used, 0) DESC, us.username`
const SELECT_RESET = `SELECT ${at(NEXT_MONTH, 1)} AS resets_at`
const UPSERT_DEFAULT = `INSERT INTO space_ai (space_id, member_quota) VALUES ($1, $2)
  ON CONFLICT (space_id) DO UPDATE SET member_quota = EXCLUDED.member_quota, updated_at = now()`
const UPSERT_MEMBER = `INSERT INTO space_ai_quotas (space_id, user_id, quota) VALUES ($1, $2, $3)
  ON CONFLICT (space_id, user_id) DO UPDATE SET quota = EXCLUDED.quota, updated_at = now()`
const DELETE_MEMBER = 'DELETE FROM space_ai_quotas WHERE space_id = $1 AND user_id = $2'
const SELECT_ROLE = 'SELECT m.role, s.owner_id FROM space_members m JOIN spaces s ON s.id = m.space_id WHERE m.space_id = $1 AND m.user_id = $2'

const override = (hasOwn: boolean, quota: number | null): Override => (hasOwn ? quota : 'none')
const effective = (own: Override, fallback: number | null): number | null => (own === 'none' ? fallback : own)

/** 这个成员此刻在这个空间叫空间 AI 的额度；不是成员（或空间不在）= null */
export async function memberBudget(pool: Pick<Pool, 'query'>, spaceId: string, userId: string): Promise<Budget | null> {
  type Row = { owner_id: string; member_quota: number | null; has_own: boolean; quota: number | null }
  const row = (await pool.query<Row>(SELECT_MEMBER, [spaceId, userId])).rows[0]
  if (!row) return null
  if (row.owner_id === userId) return { limit: null }
  const limit = effective(override(row.has_own, row.quota), row.member_quota)
  if (limit === null) return { limit: null }
  const tz = await userTimeZone(pool, row.owner_id)
  const used = (await pool.query<{ used: number; resets_at: Date }>(SELECT_USED, [spaceId, userId, tz])).rows[0]!
  return { limit, used: used.used, resetsAt: used.resets_at.toISOString() }
}

/** owner 看的额度表：缺省 + 除 owner 外每个成员的单独设、生效额度、本月已用（用得多的在前）；空间不在 = null */
export async function listQuotas(pool: Pick<Pool, 'query'>, spaceId: string): Promise<QuotaView | null> {
  const space = (await pool.query<{ owner_id: string; member_quota: number | null }>(SELECT_SPACE, [spaceId])).rows[0]
  if (!space) return null
  const tz = await userTimeZone(pool, space.owner_id)
  type Row = { user_id: string; username: string; role: string; has_own: boolean; quota: number | null; used: number }
  const [members, reset] = await Promise.all([
    pool.query<Row>(SELECT_MEMBERS, [spaceId, tz, space.owner_id]),
    pool.query<{ resets_at: Date }>(SELECT_RESET, [tz]),
  ])
  return {
    memberQuota: space.member_quota,
    timeZone: tz,
    resetsAt: reset.rows[0]!.resets_at.toISOString(),
    members: members.rows.map((r) => {
      const own = override(r.has_own, r.quota)
      return { userId: r.user_id, name: r.username, role: r.role, override: own, limit: effective(own, space.member_quota), used: r.used }
    }),
  }
}

export async function setDefaultQuota(pool: Pick<Pool, 'query'>, spaceId: string, quota: number | null): Promise<void> {
  await pool.query(UPSERT_DEFAULT, [spaceId, quota])
}

/** 给成员单独设 / 清掉（quota = 'none'）。目标不是成员、或是 owner 本人 → 返回原因（调用方回 400） */
export async function setMemberQuota(pool: Pick<Pool, 'query'>, spaceId: string, userId: string, quota: Override): Promise<string | null> {
  const row = (await pool.query<{ role: string; owner_id: string }>(SELECT_ROLE, [spaceId, userId])).rows[0]
  if (!row) return '这个人不是空间成员'
  if (row.owner_id === userId) return '空间所有者自己用不限额度'
  if (quota === 'none') await pool.query(DELETE_MEMBER, [spaceId, userId])
  else await pool.query(UPSERT_MEMBER, [spaceId, userId, quota])
  return null
}
