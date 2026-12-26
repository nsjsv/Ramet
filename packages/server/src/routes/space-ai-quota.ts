/* ---------- 空间 AI 的成员额度（space-ai-quota.ts 是口径的唯一定义） ----------
 * GET    /api/spaces/:id/ai/quota            → Budget：我自己本月的额度 { limit: null } | { limit, used, resetsAt }；owner 恒 limit = null。
 * GET    /api/spaces/:id/ai/quotas           → QuotaView：缺省额度 + 除 owner 外每个成员的单独设 / 生效额度 / 本月已用。
 * PUT    /api/spaces/:id/ai/quotas           { memberQuota: number | null } → QuotaView：改缺省（null = 不限）。
 * PUT    /api/spaces/:id/ai/quotas/:userId   { quota: number | null } → QuotaView：给这个成员单独设（null = 单独设成不限）。
 * DELETE /api/spaces/:id/ai/quotas/:userId   → QuotaView：清掉单独设，回到缺省。
 * 额度 = 1..QUOTA_MAX 的整数 token，否则 400。读自己的额度：成员都行；其余只给空间 owner（成员 403，全局 admin 不例外）；
 * 非成员 / 不存在同一个 404；目标不是成员、或是 owner 本人 400。每条路由自带 requireAuth，挂载顺序无影响。 */

import { Hono, type Context } from 'hono'
import type { Pool } from 'pg'
import { requireAuth, type AuthEnv } from '../auth.js'
import { listQuotas, memberBudget, parseQuota, QUOTA_MAX, setDefaultQuota, setMemberQuota } from '../space-ai-quota.js'

const SELECT_SPACE = `SELECT s.owner_id FROM spaces s
  JOIN space_members m ON m.space_id = s.id AND m.user_id = $2 WHERE s.id = $1`
const BAD_QUOTA = `额度要是 1 到 ${QUOTA_MAX.toLocaleString('en-US')} 之间的整数 token，或者不限`

export function spaceAiQuotaRoutes(pool: Pool) {
  const app = new Hono<AuthEnv>()
  const auth = requireAuth(pool)

  /** 只给 owner：非成员 / 不存在 404，成员 403；过了返回 null */
  async function ownerOnly(c: Context<AuthEnv>): Promise<Response | null> {
    const space = (await pool.query<{ owner_id: string }>(SELECT_SPACE, [c.req.param('id') ?? '', c.get('user').id])).rows[0]
    if (!space) return c.json({ error: 'space not found' }, 404)
    // 花的是 owner 的连接，额度也只有他能看、能改
    if (space.owner_id !== c.get('user').id) return c.json({ error: 'forbidden', message: '只有空间所有者能管空间 AI 的额度' }, 403)
    return null
  }

  async function quotaBody(c: Context<AuthEnv>, key: string): Promise<number | null | undefined> {
    const body = (await c.req.json().catch(() => null)) as Record<string, unknown> | null
    return body && typeof body === 'object' && key in body ? parseQuota(body[key]) : undefined
  }

  async function view(c: Context<AuthEnv>): Promise<Response> {
    const v = await listQuotas(pool, c.req.param('id') ?? '')
    c.header('cache-control', 'no-store')
    return v ? c.json(v) : c.json({ error: 'space not found' }, 404)
  }

  app.get('/api/spaces/:id/ai/quota', auth, async (c) => {
    const budget = await memberBudget(pool, c.req.param('id'), c.get('user').id)
    if (!budget) return c.json({ error: 'space not found' }, 404)
    c.header('cache-control', 'no-store')
    return c.json(budget)
  })

  app.get('/api/spaces/:id/ai/quotas', auth, async (c) => (await ownerOnly(c)) ?? view(c))

  app.put('/api/spaces/:id/ai/quotas', auth, async (c) => {
    const denied = await ownerOnly(c)
    if (denied) return denied
    const quota = await quotaBody(c, 'memberQuota')
    if (quota === undefined) return c.json({ error: 'invalid quota', message: BAD_QUOTA }, 400)
    await setDefaultQuota(pool, c.req.param('id'), quota)
    return view(c)
  })

  app.put('/api/spaces/:id/ai/quotas/:userId', auth, async (c) => {
    const denied = await ownerOnly(c)
    if (denied) return denied
    const quota = await quotaBody(c, 'quota')
    if (quota === undefined) return c.json({ error: 'invalid quota', message: BAD_QUOTA }, 400)
    const reason = await setMemberQuota(pool, c.req.param('id'), c.req.param('userId'), quota)
    return reason ? c.json({ error: 'invalid member', message: reason }, 400) : view(c)
  })

  app.delete('/api/spaces/:id/ai/quotas/:userId', auth, async (c) => {
    const denied = await ownerOnly(c)
    if (denied) return denied
    const reason = await setMemberQuota(pool, c.req.param('id'), c.req.param('userId'), 'none')
    return reason ? c.json({ error: 'invalid member', message: reason }, 400) : view(c)
  })

  return app
}
