// ---------- 外部 AI 授权登录（MCP 授权规范：OAuth 2.1 + PKCE） ----------
// 人只填一个网址 <Ramet>/mcp，剩下的 AI 自己走：
//   POST /mcp 得到 401 → 读两份 .well-known 元数据 → POST /api/oauth/register 登记 → 打开浏览器到 /oauth/authorize（前端 AuthorizeAi.tsx）
//   → 那个人登录、选空间、点允许（/api/oauth/approve）→ 浏览器带着授权码回到 AI → POST /api/oauth/token 换令牌，之后自己续。
// 授权码只在内存里（进程重启就作废，重新点一次即可），只用一次，绑着登记、回调地址和 PKCE。
// 对外地址按请求的 Host 算：同一台机器可能有域名和 IP 两个入口，元数据里的地址必须和 AI 填的是同一个，所以都不许缓存。
// 要挂在 requireAuth 子应用之前：AI 来的请求没有登录 cookie。授权页用的几个端点自己挂 requireAuth。

import { createHash, randomBytes } from 'node:crypto'
import { Hono, type Context } from 'hono'
import type { Pool } from 'pg'
import { requireAuth, type AuthEnv } from '../auth.js'
import { isHttpsRequest } from '../request-proto.js'
import { roleInSpace } from '../routes/pages.js'
import { clientIdOf, clientOf, parseRegistration, registeredRedirect } from './clients.js'
import { createConnection, deleteOwnConnection, listConnections, refreshTokens, revokeByToken } from './store.js'

export const MCP_PATH = '/mcp'
export const RESOURCE_METADATA_PATH = `/.well-known/oauth-protected-resource${MCP_PATH}`
const CODE_TTL_MS = 5 * 60_000

type CodeGrant = { userId: string; spaceId: string; clientId: string; clientName: string; redirectUri: string; challenge: string; expiresAt: number }
type AuthorizeRequest = { clientId: string; clientName: string; redirect: URL; redirectUri: string; challenge: string; state: string | null }

/** 这个请求是从哪个地址进来的 */
export function originOf(c: Context): string {
  return `${isHttpsRequest(c) ? 'https' : 'http'}://${c.req.header('host') ?? new URL(c.req.url).host}`
}

/** 授权页地址栏里的申请；不合格 = 给人看的原因（不跳回去：回调地址本身就可能是假的） */
function readAuthorizeRequest(params: URLSearchParams, origin: string): AuthorizeRequest | { error: string } {
  const clientId = params.get('client_id') ?? ''
  const client = clientOf(clientId)
  if (!client) return { error: '认不出是哪个 AI 在申请。请在那边清除登录后重新连接。' }
  const redirectUri = params.get('redirect_uri') ?? ''
  const redirect = registeredRedirect(client, redirectUri)
  if (!redirect) return { error: '授权要交给的地址和它登记的不一样，已经拦下。' }
  const challenge = params.get('code_challenge') ?? ''
  if (params.get('response_type') !== 'code' || params.get('code_challenge_method') !== 'S256' || !challenge) {
    return { error: '这个 AI 的授权方式 Ramet 不支持（需要 OAuth 2.1 的 PKCE）。' }
  }
  const resource = params.get('resource')
  if (resource !== null && !(URL.canParse(resource) && new URL(resource).href === `${origin}${MCP_PATH}`)) return { error: '它申请的不是这个 Ramet。' }
  return { clientId, clientName: client.name, redirect, redirectUri, challenge, state: params.get('state') }
}

/** 浏览器要带去的地址：结果 + 原样还回去的 state + 我是谁（RFC 9207，防止 AI 把别家的授权码认成这里的） */
function answerUrl(req: AuthorizeRequest, origin: string, answer: { code: string } | { error: string }): string {
  const url = new URL(req.redirect)
  for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value)
  if (req.state !== null) url.searchParams.set('state', req.state)
  url.searchParams.set('iss', origin)
  return url.href
}

export function mcpConnectRoutes(pool: Pool) {
  const app = new Hono<AuthEnv>()
  const auth = requireAuth(pool)
  const codes = new Map<string, CodeGrant>()

  app.use('/.well-known/*', noStore)
  app.use('/api/oauth/*', noStore)

  // 带路径和不带路径的两种写法客户端都会试
  app.on('GET', [RESOURCE_METADATA_PATH, '/.well-known/oauth-protected-resource'], (c) => {
    const origin = originOf(c)
    return c.json({ resource: `${origin}${MCP_PATH}`, authorization_servers: [origin], bearer_methods_supported: ['header'], resource_name: 'Ramet' })
  })

  app.get('/.well-known/oauth-authorization-server', (c) => {
    const origin = originOf(c)
    return c.json({
      issuer: origin,
      authorization_endpoint: `${origin}/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      revocation_endpoint: `${origin}/api/oauth/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      authorization_response_iss_parameter_supported: true,
    })
  })

  // 别的元数据没有：不能落进前端的入口页，客户端会拿一份 HTML 当 JSON 解
  app.all('/.well-known/*', (c) => c.json({ error: 'not found' }, 404))

  app.post('/api/oauth/register', async (c) => {
    const client = parseRegistration(await c.req.json().catch(() => null))
    if (!client) return c.json({ error: 'invalid_redirect_uri', error_description: 'redirect_uris must be https URLs or http loopback URLs' }, 400)
    return c.json(
      {
        client_id: clientIdOf(client),
        client_name: client.name,
        redirect_uris: client.redirectUris,
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: 'none',
      },
      201,
    )
  })

  // ---------- 授权页（登录 cookie）：地址栏的查询串原样交上来，每一步都重新核对 ----------

  app.get('/api/oauth/request', auth, (c) => {
    const req = readAuthorizeRequest(new URL(c.req.url).searchParams, originOf(c))
    return 'error' in req ? c.json(req, 400) : c.json({ name: req.clientName, returnsTo: req.redirect.host })
  })

  app.post('/api/oauth/approve', auth, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { query?: unknown; spaceId?: unknown } | null
    if (typeof body?.query !== 'string' || typeof body.spaceId !== 'string') return c.json({ error: 'query and spaceId required' }, 400)
    const origin = originOf(c)
    const req = readAuthorizeRequest(new URLSearchParams(body.query), origin)
    if ('error' in req) return c.json(req, 400)
    const userId = c.get('user').id
    if ((await roleInSpace(pool, c.get('user'), body.spaceId)) === null) return c.json({ error: 'space not found' }, 404)
    const now = Date.now()
    for (const [code, grant] of codes) if (grant.expiresAt <= now) codes.delete(code)
    const code = randomBytes(32).toString('base64url')
    const { clientId, clientName, redirectUri, challenge } = req
    codes.set(code, { userId, spaceId: body.spaceId, clientId, clientName, redirectUri, challenge, expiresAt: now + CODE_TTL_MS })
    return c.json({ redirect: answerUrl(req, origin, { code }) })
  })

  app.post('/api/oauth/deny', auth, async (c) => {
    const body = (await c.req.json().catch(() => null)) as { query?: unknown } | null
    if (typeof body?.query !== 'string') return c.json({ error: 'query required' }, 400)
    const origin = originOf(c)
    const req = readAuthorizeRequest(new URLSearchParams(body.query), origin)
    return 'error' in req ? c.json(req, 400) : c.json({ redirect: answerUrl(req, origin, { error: 'access_denied' }) })
  })

  // ---------- AI 换令牌 / 续令牌 / 退出 ----------

  app.post('/api/oauth/token', async (c) => {
    const form = new URLSearchParams(await c.req.text())
    const clientId = form.get('client_id') ?? ''
    if (form.get('grant_type') === 'refresh_token') {
      const tokens = await refreshTokens(pool, form.get('refresh_token') ?? '', clientId)
      return tokens ? c.json(tokens) : c.json({ error: 'invalid_grant' }, 400)
    }
    if (form.get('grant_type') !== 'authorization_code') return c.json({ error: 'unsupported_grant_type' }, 400)
    const code = form.get('code') ?? ''
    const grant = codes.get(code)
    // 先作废再核对：对不上也不给第二次机会
    codes.delete(code)
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url')
    const valid = grant && grant.expiresAt > Date.now() && grant.clientId === clientId && grant.redirectUri === form.get('redirect_uri') && grant.challenge === challenge
    if (!valid) return c.json({ error: 'invalid_grant' }, 400)
    // 点完允许到这里之间被移出了空间：连接落不了库
    if ((await roleInSpace(pool, { id: grant.userId, role: 'user' }, grant.spaceId)) === null) return c.json({ error: 'invalid_grant' }, 400)
    return c.json(await createConnection(pool, grant))
  })

  app.post('/api/oauth/revoke', async (c) => {
    await revokeByToken(pool, new URLSearchParams(await c.req.text()).get('token') ?? '')
    return c.body(null, 200)
  })

  // ---------- 设置 → AI 连接 ----------

  app.get('/api/me/mcp-connections', auth, async (c) => c.json(await listConnections(pool, c.get('user').id)))

  app.delete('/api/me/mcp-connections/:id', auth, async (c) => {
    const gone = await deleteOwnConnection(pool, c.get('user').id, c.req.param('id'))
    return gone ? c.json({}) : c.json({ error: 'connection not found' }, 404)
  })

  return app
}

async function noStore(c: Context, next: () => Promise<void>): Promise<void> {
  await next()
  c.header('Cache-Control', 'no-store')
}
