/* ---------- 空间 AI 的成员额度（真库 + test-kit；模型是假的） ----------
 * 接口：额度表只给 owner（成员 403、非成员 404）；缺省 / 单独设 / 单独不限 / 清掉；目标是 owner 或非成员、额度写法不对 400；
 *   成员读自己的额度，owner 恒不限；移出成员连带清掉单独设。
 * 口径：已用 = 本月（owner 时区）这个空间里他叫空间 AI 的 input + output + cache write；cache read、上个月、别的空间、别人、别的来源不算。
 * 生效：开跑前已用完 → 不请求模型、失败说明；owner 不受限；中途用完停在这一步、历史以说明收尾、照常记账；单独不限 / 调高后能再用。 */
import { describe, expect, it } from 'vitest'
import type { Message } from '@earendil-works/pi-ai'
import { insertConnection } from './ai-connections.js'
import { recordUsage, type UsageRecord } from './ai-usage.js'
import { AssistantDriver } from './agents/drivers/assistant/driver.js'
import { runOnce } from './agents/drivers/assistant/run-once.js'
import { brief, callTool, say, script } from './agents/drivers/assistant/test-model.js'
import { SPACE_AI_ID } from './agents/space-ai.js'
import { assistantSecret, base, insertUser, joinPageSpace, login, pool, setupPage } from './agents/test-kit.js'
import { mintPageToken } from './page-read.js'
import type { Budget, QuotaView } from './space-ai-quota.js'

async function call<T = unknown>(method: string, path: string, cookie: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: res.status, json: (await res.json()) as T }
}

/** alice 的团队空间（启用空间 AI，用她的连接）+ 一页；bob 是成员 */
async function world() {
  const { cookie, pageId } = await setupPage()
  const aliceId = (await pool.query<{ id: string }>("SELECT id FROM users WHERE username = 'alice'")).rows[0]!.id
  const spaceId = (await pool.query<{ space_id: string }>('SELECT space_id FROM pages WHERE id = $1', [pageId])).rows[0]!.space_id
  const conn = await insertConnection(pool, aliceId, { name: 'a', protocol: 'anthropic', baseUrl: null, model: 'claude-opus-5-5' }, 'sk-ant-test-quota-1111', assistantSecret)
  await pool.query('INSERT INTO space_ai (space_id, connection_id, name) VALUES ($1, $2, $3)', [spaceId, conn.id, '小助手'])
  const bobCookie = await joinPageSpace(pageId, 'bob')
  const bobId = (await pool.query<{ id: string }>("SELECT id FROM users WHERE username = 'bob'")).rows[0]!.id
  const quotas = `/api/spaces/${spaceId}/ai/quotas`
  const mine = `/api/spaces/${spaceId}/ai/quota`
  return { cookie, pageId, aliceId, spaceId, bobCookie, bobId, quotas, mine }
}
type World = Awaited<ReturnType<typeof world>>

const spend = (w: World, r: Partial<UsageRecord>): Promise<void> =>
  recordUsage(pool, { payerId: w.aliceId, actorId: w.bobId, spaceId: w.spaceId, source: 'space_ai', model: 'm', requests: 1, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, ...r })

const token = (w: World, userId: string): string =>
  mintPageToken(userId, SPACE_AI_ID, { pageId: w.pageId, agentId: SPACE_AI_ID, canDispatch: false, space: w.spaceId, readOnly: true })

function spaceDriver(fake: ReturnType<typeof script>): AssistantDriver {
  return new AssistantDriver({ pool, stream: fake.stream, secretKey: assistantSecret, catalog: null, mode: 'space' })
}

describe('额度接口', () => {
  it('只给 owner；缺省 / 单独设 / 单独不限 / 清掉；写法不对、目标不对 400；成员读自己的，owner 恒不限', async () => {
    const w = await world()
    const carolId = await insertUser('carol')
    const carol = await login('carol')
    expect((await call('GET', w.quotas, w.bobCookie)).status).toBe(403)
    expect((await call('PUT', w.quotas, w.bobCookie, { memberQuota: 10 })).status).toBe(403)
    expect((await call('PUT', `${w.quotas}/${w.bobId}`, w.bobCookie, { quota: 10 })).status).toBe(403)
    expect((await call('GET', w.quotas, carol)).status).toBe(404)
    expect((await call('GET', w.mine, carol)).status).toBe(404)

    const first = (await call<QuotaView>('GET', w.quotas, w.cookie)).json
    expect(first).toMatchObject({ memberQuota: null, members: [{ userId: w.bobId, name: 'bob', role: 'member', override: 'none', limit: null, used: 0 }] })
    expect(Date.parse(first.resetsAt)).toBeGreaterThan(Date.now())
    expect(Date.parse(first.resetsAt)).toBeLessThan(Date.now() + 32 * 24 * 3600_000)
    expect((await call('GET', w.mine, w.bobCookie)).json).toEqual({ limit: null })

    expect((await call<QuotaView>('PUT', w.quotas, w.cookie, { memberQuota: 1000 })).json.members[0]).toMatchObject({ override: 'none', limit: 1000 })
    const bob = (await call<Budget>('GET', w.mine, w.bobCookie)).json
    expect(bob).toMatchObject({ limit: 1000, used: 0 })
    expect('resetsAt' in bob && bob.resetsAt).toBe(first.resetsAt)
    expect((await call<QuotaView>('PUT', `${w.quotas}/${w.bobId}`, w.cookie, { quota: 5000 })).json.members[0]).toMatchObject({ override: 5000, limit: 5000 })
    expect((await call<QuotaView>('PUT', `${w.quotas}/${w.bobId}`, w.cookie, { quota: null })).json.members[0]).toMatchObject({ override: null, limit: null })
    expect((await call('GET', w.mine, w.bobCookie)).json).toEqual({ limit: null })
    expect((await call<QuotaView>('DELETE', `${w.quotas}/${w.bobId}`, w.cookie)).json.members[0]).toMatchObject({ override: 'none', limit: 1000 })
    expect((await call('GET', w.mine, w.cookie)).json).toEqual({ limit: null })

    for (const bad of [0, -1, 1.5, '100', 1e13, true]) expect((await call('PUT', w.quotas, w.cookie, { memberQuota: bad })).status).toBe(400)
    expect((await call('PUT', w.quotas, w.cookie, {})).status).toBe(400)
    expect((await call('PUT', `${w.quotas}/${w.bobId}`, w.cookie, { quota: 0 })).status).toBe(400)
    expect((await call('PUT', `${w.quotas}/${w.aliceId}`, w.cookie, { quota: 10 })).status).toBe(400)
    expect((await call('PUT', `${w.quotas}/${carolId}`, w.cookie, { quota: 10 })).status).toBe(400)
    expect((await call('DELETE', `${w.quotas}/${carolId}`, w.cookie)).status).toBe(400)

    // 移出成员：单独设连带清掉
    await call('PUT', `${w.quotas}/${w.bobId}`, w.cookie, { quota: 5000 })
    await pool.query('DELETE FROM space_members WHERE space_id = $1 AND user_id = $2', [w.spaceId, w.bobId])
    expect((await pool.query('SELECT 1 FROM space_ai_quotas WHERE space_id = $1', [w.spaceId])).rowCount).toBe(0)
    expect((await call<QuotaView>('GET', w.quotas, w.cookie)).json.members).toEqual([])
  })

  it('已用 = 本月（owner 时区）这个空间里他叫空间 AI 的 input + output + cache write', async () => {
    const w = await world()
    // owner 在 UTC+14：本月 1 号 0 点比 UTC 早 14 小时，按 UTC 算的话下面「月初后 1 小时」那行会被漏掉
    await pool.query("UPDATE users SET time_zone = 'Pacific/Kiritimati' WHERE id = $1", [w.aliceId])
    await call('PUT', w.quotas, w.cookie, { memberQuota: 1_000_000 })
    await spend(w, { input: 100, output: 20, cacheRead: 5000, cacheWrite: 7 })
    const other = (await call<{ id: string }>('POST', '/api/spaces', w.cookie, { name: '另一个' })).json.id
    await spend(w, { spaceId: other, input: 1000 })
    await spend(w, { actorId: w.aliceId, input: 1000 })
    await spend(w, { source: 'genet', spaceId: null, payerId: w.bobId, input: 1000 })
    const start = `(date_trunc('month', now() AT TIME ZONE 'Pacific/Kiritimati') AT TIME ZONE 'Pacific/Kiritimati')`
    const backdate = (input: number, at: string): Promise<unknown> =>
      pool.query(`INSERT INTO ai_usage (payer_id, actor_id, space_id, source, model, input, at) VALUES ($1, $2, $3, 'space_ai', 'm', $4, ${at})`, [w.aliceId, w.bobId, w.spaceId, input])
    await backdate(3, `${start} + interval '1 hour'`)
    await backdate(1000, `${start} - interval '1 hour'`)
    await backdate(1000, `now() - interval '40 days'`)
    expect((await call('GET', w.mine, w.bobCookie)).json).toMatchObject({ limit: 1_000_000, used: 130 })
    expect((await call<QuotaView>('GET', w.quotas, w.cookie)).json).toMatchObject({ timeZone: 'Pacific/Kiritimati', members: [{ userId: w.bobId, used: 130 }] })
  })
})

describe('额度生效', () => {
  it('开跑前已用完：不请求模型、失败说明；owner 照常；单独不限 / 调高后能再用', async () => {
    const w = await world()
    await call('PUT', w.quotas, w.cookie, { memberQuota: 100 })
    await spend(w, { input: 60, output: 40, cacheRead: 9999 })
    const fake = script(say('答'))
    const d = spaceDriver(fake)
    try {
      await expect(runOnce(d, { url: base, token: token(w, w.bobId), blocks: [{ type: 'text', text: '问' }] })).rejects.toThrow('额度（100 token）已经用完')
      expect(fake.calls).toHaveLength(0)
      expect(await runOnce(d, { url: base, token: token(w, w.aliceId), blocks: [{ type: 'text', text: '问' }] })).toMatchObject({ text: '答' })
      await call('PUT', `${w.quotas}/${w.bobId}`, w.cookie, { quota: null })
      expect(await runOnce(d, { url: base, token: token(w, w.bobId), blocks: [{ type: 'text', text: '问' }] })).toMatchObject({ text: '答' })
      await call('DELETE', `${w.quotas}/${w.bobId}`, w.cookie)
      await call('PUT', w.quotas, w.cookie, { memberQuota: 101 })
      expect(await runOnce(d, { url: base, token: token(w, w.bobId), blocks: [{ type: 'text', text: '问' }] })).toMatchObject({ text: '答' })
    } finally {
      d.kill()
    }
  })

  it('一轮中途用完：停在这一步，历史以说明收尾，照常记账', async () => {
    const w = await world()
    await call('PUT', w.quotas, w.cookie, { memberQuota: 100 })
    // 每步 60（cache read 不算）：第一步后 60 < 100 接着问，第二步后 120 ≥ 100 停下，第三次不会问
    const step = { input: 50, output: 10, cacheRead: 500 }
    const fake = script(callTool('c1', 'search_pages', { query: '笔记' }, step), callTool('c2', 'search_pages', { query: '笔记' }, step), say('不该到这里'))
    const d = spaceDriver(fake)
    try {
      const { sessionId } = await d.newSession('', [{ mcp: { url: base, token: token(w, w.bobId) } }])
      const res = await d.prompt(sessionId, [{ type: 'text', text: '一直搜' }])
      expect(res.stopReason).toBe('end_turn')
      expect(fake.calls).toHaveLength(2)
      const history = (await pool.query<{ messages: Message[] }>('SELECT messages FROM assistant_sessions WHERE id = $1', [sessionId])).rows[0]!.messages
      expect(brief(history.at(-1)!)).toEqual({ role: 'assistant', text: expect.stringContaining('额度用完了') })
      expect(history.filter((m) => m.role === 'toolResult')).toHaveLength(2)
      expect((await call('GET', w.mine, w.bobCookie)).json).toMatchObject({ limit: 100, used: 120 })
      // 下一轮：开跑前就拦下
      await expect(d.prompt(sessionId, [{ type: 'text', text: '接着' }])).rejects.toThrow('已经用完')
      expect(fake.calls).toHaveLength(2)
    } finally {
      d.kill()
    }
  })
})
