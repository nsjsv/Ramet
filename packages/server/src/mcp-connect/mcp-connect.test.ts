/* ---------- 外部 AI 授权登录与 /mcp（真库 + 完整服务；AI 一侧用官方 MCP SDK 的客户端，浏览器一侧用带 cookie 的请求代点） ---------- */
import { randomBytes, createHash } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { UnauthorizedError, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import type { OAuthClientInformationMixed, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { describe, expect, test } from 'vitest'
import { base, call as browser, onCleanup, pool, postPage, team, type Team } from '../collections/test-kit.js'
import { clientIdOf, clientOf, parseRegistration, registeredRedirect } from './clients.js'

const CALLBACK = 'http://localhost:43117/callback'
// 不经 SDK、自己拼申请的那几条用
const VERIFIER = randomBytes(32).toString('base64url')
const CLIENT_ID = clientIdOf({ name: '手写的客户端', redirectUris: [CALLBACK] })

/** AI 那一侧要自己存的东西：登记、PKCE、令牌、浏览器该打开哪个地址 */
class AiSide implements OAuthClientProvider {
  registration: OAuthClientInformationMixed | undefined
  saved: OAuthTokens | undefined
  verifier = ''
  opened: URL | undefined
  readonly redirectUrl = CALLBACK
  readonly clientMetadata = { client_name: 'Claude Code', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }
  clientInformation() { return this.registration }
  saveClientInformation(info: OAuthClientInformationMixed) { this.registration = info }
  tokens() { return this.saved }
  saveTokens(tokens: OAuthTokens) { this.saved = tokens }
  redirectToAuthorization(url: URL) { this.opened = url }
  saveCodeVerifier(verifier: string) { this.verifier = verifier }
  codeVerifier() { return this.verifier }
}

const answer = async (cookie: string, step: 'approve' | 'deny', body: unknown) => {
  const res = await browser<{ redirect?: string; error?: string }>('POST', `/api/oauth/${step}`, cookie, body)
  return { status: res.status, redirect: res.body.redirect ? new URL(res.body.redirect) : null }
}

const connect = async (ai: AiSide): Promise<Client> => {
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: ai }))
  onCleanup(() => client.close())
  return client
}

/** 走完一次授权：第一次连被拦下、浏览器打开授权页、cookie 的主人选 spaceId 点允许、AI 换到令牌 */
async function authorized(cookie: string, spaceId: string): Promise<AiSide> {
  const ai = new AiSide()
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { authProvider: ai })
  await expect(new Client({ name: 'test', version: '1' }).connect(transport)).rejects.toThrow(UnauthorizedError)
  const approved = await answer(cookie, 'approve', { query: ai.opened!.search, spaceId })
  expect(approved.status).toBe(200)
  await transport.finishAuth(approved.redirect!.searchParams.get('code')!)
  return ai
}

const textOf = (result: unknown): string => (result as { content: Array<{ text: string }> }).content[0]!.text
const tool = async (client: Client, name: string, args: Record<string, unknown>) => textOf(await client.callTool({ name, arguments: args }))
const idIn = (text: string, kind: 'page' | 'collection'): string => new RegExp(`${kind}:([0-9a-f-]{36})`).exec(text)![1]!
const withToken = (token: string) => fetch(`${base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' })
const tokenEndpoint = async (form: Record<string, string>) => {
  const res = await fetch(`${base}/api/oauth/token`, { method: 'POST', body: new URLSearchParams(form) })
  return { status: res.status, body: (await res.json()) as Partial<OAuthTokens> & { error?: string } }
}

describe('授权登录', () => {
  test('只填网址：被拦下 → 发现 → 登记 → 授权 → 建看板、加卡片、改状态、读回来', async () => {
    const t = await team()
    const ai = await authorized(t.member.cookie, t.spaceId)
    const client = await connect(ai)
    expect(client.getInstructions()).toContain('这个空间：')

    const names = (await client.listTools()).tools.map((x) => x.name)
    expect(names).toEqual(expect.arrayContaining(['read_page', 'edit_page', 'search_pages', 'create_page', 'read_collection', 'set_props', 'create_collection']))
    // 要在页面上点同意的、要写 AI 那台机器硬盘的，都没有
    for (const absent of ['propose_memory', 'use_skill', 'run_agent', 'dispatch_task']) expect(names).not.toContain(absent)

    const board = idIn(
      await tool(client, 'create_collection', {
        title: '开发看板',
        ops: [
          { op: 'add_prop', name: '进度', type: 'select', options: ['待做', '在做', '等你试'] },
          { op: 'add_view', name: '看板', layout: 'board', group_by: '进度' },
        ],
      }),
      'collection',
    )
    const card = idIn(await tool(client, 'create_page', { title: '视图记忆', parentId: `collection:${board}`, props: { 进度: '待做' }, text: '每个文件夹记自己的' }), 'page')
    await tool(client, 'set_props', { rowIds: [card], props: { 进度: '等你试' } })
    expect(await tool(client, 'read_collection', { collectionId: board, view: '看板' })).toContain('进度：等你试')
    expect(await tool(client, 'read_page', { pageId: card })).toContain('每个文件夹记自己的')
    // 没说放哪就在空间的公共区：AI 用的是单独的账号时，别的成员也看得到它建的看板
    expect((await browser('GET', `/api/collections/${board}/rows`, t.owner.cookie)).status).toBe(200)
  })

  test('参数名写错：直说缺哪个、有哪些能用，不拿着空参数去撞出个 401', async () => {
    const t = await team()
    const client = await connect(await authorized(t.member.cookie, t.spaceId))
    expect(await tool(client, 'read_page', { id: 'x' })).toBe('缺参数 pageId；不认识 id。可用的参数：pageId、blockId、offset、limit')
  })

  test('拒绝：浏览器带着 access_denied 回去，state 和 iss 都在', async () => {
    const t = await team()
    const query = authorizeQuery({ state: 'abc' })
    const denied = await answer(t.owner.cookie, 'deny', { query })
    expect(Object.fromEntries(denied.redirect!.searchParams)).toEqual({ error: 'access_denied', state: 'abc', iss: base })
  })

  test('没登录看不到申请，也批不了；不是空间的人不能把它交出去', async () => {
    const t = await team()
    const query = authorizeQuery()
    expect((await fetch(`${base}/api/oauth/request${query}`)).status).toBe(401)
    expect((await fetch(`${base}/api/oauth/approve`, { method: 'POST', body: JSON.stringify({ query, spaceId: t.spaceId }) })).status).toBe(401)
    expect((await answer(t.outsider.cookie, 'approve', { query, spaceId: t.spaceId })).status).toBe(404)
  })

  test.each([
    ['回调地址不是登记的', { redirect_uri: 'https://evil.test/callback' }],
    ['没有 PKCE', { code_challenge: '' }],
    ['PKCE 用明文', { code_challenge_method: 'plain' }],
    ['申请的是别的服务', { resource: 'https://other.test/mcp' }],
    ['编的 client_id', { client_id: 'nope' }],
  ])('授权页拦下：%s', async (_what, over) => {
    const t = await team()
    const query = authorizeQuery(over)
    expect((await browser('GET', `/api/oauth/request${query}`, t.owner.cookie)).status).toBe(400)
    expect(await answer(t.owner.cookie, 'approve', { query, spaceId: t.spaceId })).toEqual({ status: 400, redirect: null })
  })

  test('授权码：校验码不对、用第二次，都换不到令牌', async () => {
    const t = await team()
    const codeFor = async () => (await answer(t.owner.cookie, 'approve', { query: authorizeQuery(), spaceId: t.spaceId })).redirect!.searchParams.get('code')!
    const form = (code: string) => ({ grant_type: 'authorization_code', code, client_id: CLIENT_ID, redirect_uri: CALLBACK, code_verifier: VERIFIER })
    expect(await tokenEndpoint({ ...form(await codeFor()), code_verifier: 'wrong' })).toEqual({ status: 400, body: { error: 'invalid_grant' } })
    const code = await codeFor()
    expect((await tokenEndpoint(form(code))).status).toBe(200)
    expect(await tokenEndpoint(form(code))).toEqual({ status: 400, body: { error: 'invalid_grant' } })
  })
})

describe('令牌', () => {
  test('访问令牌过期后自己续上；几个会话同时拿旧的来续都行，过了宽限再用就整条作废', async () => {
    const t = await team()
    const ai = await authorized(t.owner.cookie, t.spaceId)
    const first = ai.saved!
    await pool.query("UPDATE mcp_tokens SET expires_at = now() - interval '1 second' WHERE kind = 'access'")
    await connect(ai)
    expect(ai.saved!.access_token).not.toBe(first.access_token)

    const again = { grant_type: 'refresh_token', refresh_token: first.refresh_token!, client_id: ai.registration!.client_id }
    expect((await tokenEndpoint(again)).status).toBe(200)
    expect((await tokenEndpoint({ ...again, client_id: CLIENT_ID })).status).toBe(400)
    await pool.query("UPDATE mcp_tokens SET replaced_at = replaced_at - interval '2 minutes'")
    expect((await tokenEndpoint(again)).status).toBe(400)
    expect((await withToken(ai.saved!.access_token)).status).toBe(401)
  })

  test('令牌只在 /mcp 有用，不能直接打里面的端点', async () => {
    const t = await team()
    const ai = await authorized(t.owner.cookie, t.spaceId)
    const res = await fetch(`${base}/api/ramet/tools`, { headers: { authorization: `Bearer ${ai.saved!.access_token}` } })
    expect(res.status).toBe(401)
  })

  test('自己断开、AI 退出、被移出空间：手上的令牌立刻失效', async () => {
    const t = await team()
    const cut = async (how: (ai: AiSide) => Promise<unknown>) => {
      const ai = await authorized(t.member.cookie, t.spaceId)
      expect((await withToken(ai.saved!.access_token)).status).not.toBe(401)
      await how(ai)
      expect((await withToken(ai.saved!.access_token)).status).toBe(401)
    }
    await cut(async () => {
      const mine = await browser<Array<{ id: string; name: string; space: { id: string } }>>('GET', '/api/me/mcp-connections', t.member.cookie)
      expect(mine.body).toMatchObject([{ name: 'Claude Code', space: { id: t.spaceId } }])
      expect((await browser('DELETE', `/api/me/mcp-connections/${mine.body[0]!.id}`, t.owner.cookie)).status).toBe(404)
      expect((await browser('DELETE', `/api/me/mcp-connections/${mine.body[0]!.id}`, t.member.cookie)).status).toBe(200)
    })
    await cut((ai) => fetch(`${base}/api/oauth/revoke`, { method: 'POST', body: new URLSearchParams({ token: ai.saved!.refresh_token! }) }))
    await cut(() => browser('DELETE', `/api/spaces/${t.spaceId}/members/${t.member.id}`, t.owner.cookie))
  })
})

describe('范围', () => {
  test('选的空间里他看得到的都行，含自己的私人页；别的空间、别人的私人页当不存在', async () => {
    const t = await team()
    const pages = await placed(t)
    const client = await connect(await authorized(t.member.cookie, t.spaceId))
    for (const id of [pages.open, pages.mine]) {
      expect(await tool(client, 'edit_page', { pageId: id, ops: [{ op: 'replace', old: '', new: '看板搬家' }] })).toContain('已写回')
      expect(await tool(client, 'read_page', { pageId: id })).toContain('看板搬家')
    }
    for (const id of [pages.elsewhere, pages.hers]) {
      expect(await tool(client, 'read_page', { pageId: id })).toContain('没有找到页面')
      expect(await tool(client, 'edit_page', { pageId: id, ops: [{ op: 'replace', old: '', new: 'x' }] })).toContain('写回失败')
      expect(await tool(client, 'rename_page', { pageId: id, title: 'x' })).toContain('改名失败')
    }
    const found = await tool(client, 'search_pages', { query: '范围测试' })
    for (const id of [pages.open, pages.mine]) expect(found).toContain(id)
    for (const id of [pages.elsewhere, pages.hers]) expect(found).not.toContain(id)
  })
})

describe('移进回收站', () => {
  test('授权时同意过，不再弹卡：几行一起移、再恢复；范围外的一页混在里面就都不动', async () => {
    const t = await team()
    const pages = await placed(t)
    const client = await connect(await authorized(t.member.cookie, t.spaceId))
    const live = async (id: string) => (await pool.query('SELECT 1 FROM live_pages WHERE id = $1', [id])).rowCount === 1
    const child = await postPage(t.owner.cookie, { space_id: t.spaceId, parent_id: pages.open, title: '子页' })

    expect(await tool(client, 'trash_page', { pageIds: [pages.open, pages.hers] })).toContain('page not found')
    expect(await live(pages.open)).toBe(true)
    expect(await tool(client, 'trash_page', { pageIds: [`page:${pages.open}`, pages.mine] })).toContain('共 3 个')
    expect([await live(pages.open), await live(child), await live(pages.mine)]).toEqual([false, false, false])
    // 跟着上级一起删的不能单独恢复；别人的、别的空间的当不在回收站
    expect(await tool(client, 'restore_page', { pageIds: [child] })).toContain('恢复失败')
    expect((await browser('POST', `/api/pages/${pages.hers}/trash`, t.owner.cookie)).status).toBe(200)
    expect((await browser('POST', `/api/pages/${pages.elsewhere}/trash`, t.member.cookie)).status).toBe(200)
    for (const id of [pages.hers, pages.elsewhere]) expect(await tool(client, 'restore_page', { pageIds: [id] })).toContain('回收站里没有')
    expect(await tool(client, 'restore_page', { pageIds: [pages.open, pages.mine] })).toContain('已恢复 3 个')
    expect([await live(pages.open), await live(child), await live(pages.mine)]).toEqual([true, true, true])
  })
})

describe('登记', () => {
  test('client_id 带着登记的全部内容，回环地址不比端口，https 要一字不差', () => {
    const client = parseRegistration({ client_name: ' 看板\u202e助手 ', redirect_uris: ['http://localhost:1/callback', 'https://ai.test/cb'] })!
    expect(client.name).toBe('看板 助手')
    expect(clientOf(clientIdOf(client))).toEqual(client)
    expect(registeredRedirect(client, 'http://localhost:9999/callback')).not.toBeNull()
    for (const other of ['http://localhost:1/other', 'http://127.0.0.1:1/callback', 'https://ai.test:8443/cb', 'https://ai.test/cb?x=1']) expect(registeredRedirect(client, other)).toBeNull()
  })

  test.each(['javascript:alert(1)', 'http://ai.test/cb', 'https://user:pw@ai.test/cb', 'https://ai.test/cb#x', 'data:text/html,x', ''])('不收回调地址 %s', (uri) => {
    expect(parseRegistration({ client_name: 'x', redirect_uris: ['https://ok.test/cb', uri] })).toBeNull()
  })
})

function authorizeQuery(over: Record<string, string> = {}): string {
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    redirect_uri: CALLBACK,
    code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
    code_challenge_method: 'S256',
    resource: `${base}/mcp`,
    ...over,
  })
  return `?${params}`
}

/** 四种位置各一页，标题都搜得到：公共区、member 自己的私人区、owner 的私人区、owner 的另一个空间 */
async function placed(t: Team) {
  const page = (cookie: string, body: Record<string, unknown>) => postPage(cookie, { title: '范围测试', ...body })
  const elsewhere = (await browser<{ id: string }>('POST', '/api/spaces', t.member.cookie, { name: '另一个' })).body.id
  return {
    open: await page(t.owner.cookie, { space_id: t.spaceId }),
    mine: await page(t.member.cookie, { space_id: t.spaceId, private: true }),
    hers: await page(t.owner.cookie, { space_id: t.spaceId, private: true }),
    elsewhere: await page(t.member.cookie, { space_id: elsewhere }),
  }
}
