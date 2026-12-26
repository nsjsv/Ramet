// ---------- /mcp：外部 AI 直接连进来的 MCP（Streamable HTTP，无状态） ----------
// 与 agent 机器上的 stdio 进程同一套工具（mcp/server.mjs），只是工具打的「中心」就在本进程里：不出网，直接进路由。
// AI 手里的令牌只在这里有用。每个请求换成一把当场签、用完就收的内部凭证（page-read.ts），收窄到授权的那个空间
// （加上他自己的私人区），所以能做什么仍由 /api/ramet/* 那一层闸门决定，不为外部 AI 另写一套。
// 要挂在 requireAuth 子应用之前。

import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js'
import { Hono, type Context } from 'hono'
import type { Pool } from 'pg'
import { spaceOverview } from '../agents/space-ai.js'
import { callVia } from '../mcp/lib.mjs'
import { rametServer } from '../mcp/server.mjs'
import { mintPageToken, revokePageToken } from '../page-read.js'
import type { SpaceScope } from '../page-visibility.js'
import { MCP_PATH, originOf, RESOURCE_METADATA_PATH } from './oauth-routes.js'
import { connectionOf } from './store.js'

/** 要把文件写到 AI 那台机器上的工具：这里写下去的是服务器自己的硬盘 */
const NEEDS_AI_DISK = ['use_skill']

const instructions = (overview: string): string =>
  [
    '你连着 Ramet：多人协作的 Markdown 知识库，页面可以是文档，也可以是合集（像数据库的一张表，能看成表格、看板）。',
    '你以授权你的那个人的身份读写，范围只有下面这一个空间。',
    '工具说明里的「当前页」在这里不存在：新建页面、合集时不给 parentId，就放在空间顶层。',
    '',
    overview,
  ].join('\n')

export function mcpEndpoint(pool: Pool, route: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const app = new Hono()

  app.all(MCP_PATH, async (c) => {
    const connection = await connectionOf(pool, bearerOf(c))
    if (!connection) {
      c.header('WWW-Authenticate', `Bearer resource_metadata="${originOf(c)}${RESOURCE_METADATA_PATH}"`)
      return c.json({ error: 'unauthorized' }, 401)
    }
    // 没有服务端主动推的消息，也没有会话要结束
    if (c.req.method !== 'POST') return c.json({ error: 'method not allowed' }, 405, { Allow: 'POST' })
    const body: unknown = await c.req.json().catch(() => null)
    if (body === null) return c.json({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null }, 400)

    const scope: SpaceScope = { space: connection.spaceId, privateOf: connection.userId }
    const token = mintPageToken(connection.userId, 'mcp', { space: connection.spaceId, privateOf: connection.userId, mayTrash: true })
    const server = rametServer({
      call: callVia((path, init) => route(path, { ...init, headers: { ...init.headers, authorization: `Bearer ${token}` } })),
      without: NEEDS_AI_DISK,
      ...(isInitializeRequest(body) ? { instructions: instructions(await spaceOverview(pool, scope)) } : {}),
    })
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true })
    try {
      await server.connect(transport)
      return await transport.handleRequest(c.req.raw, { parsedBody: body })
    } finally {
      revokePageToken(token)
      await server.close()
    }
  })

  return app
}

function bearerOf(c: Context): string {
  const header = c.req.header('authorization') ?? ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}
