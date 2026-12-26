// ---------- Ramet 的 MCP 服务本体（与传输无关，纯 JS）----------
// 两处用：agent 所在机器上的 stdio 进程（ramet.mjs，经网络打中心），中心自己的 /mcp（mcp-connect/mcp-endpoint.ts，直接进路由）。
// 工具按模块拆在 ./tools/*.mjs，每个模块导出 tools: [{ name, define(caps), run(args, { call }) }]；
// 这里问中心这把凭证能用哪些工具（GET /api/ramet/tools，被叫的会话没有 run_agent）、列出、分发。
// 权限判定全在中心端点，工具只管把话带到。

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { reply } from './lib.mjs'
import * as collections from './tools/collections.mjs'
import * as comments from './tools/comments.mjs'
import * as dispatch from './tools/dispatch.mjs'
import * as handled from './tools/handled.mjs'
import * as hub from './tools/hub.mjs'
import * as images from './tools/images.mjs'
import * as memory from './tools/memory.mjs'
import * as pages from './tools/pages.mjs'
import * as skills from './tools/skills.mjs'
import * as spaces from './tools/spaces.mjs'
import * as team from './tools/team.mjs'
import * as timers from './tools/timers.mjs'
import * as watches from './tools/watches.mjs'

const ALL = [...pages.tools, ...images.tools, ...collections.tools, ...hub.tools, ...memory.tools, ...dispatch.tools, ...skills.tools, ...spaces.tools, ...team.tools, ...timers.tools, ...watches.tools, ...handled.tools, ...comments.tools]
/** 中心不认识 /api/ramet/tools 或暂时不通时的兜底：只留三个基础工具 */
const FALLBACK = { tools: ['read_page', 'read_image', 'edit_page'], agents: [] }

/** 参数名对不上就在这里说清楚：放过去的话，工具会拿着 undefined 去打中心，AI 看到的是 401、404 这种不相干的错 */
function wrongArgs({ properties = {}, required = [] }, args) {
  const missing = required.filter((k) => args[k] === undefined)
  if (missing.length === 0) return null
  const unknown = Object.keys(args).filter((k) => !(k in properties))
  return `缺参数 ${missing.join('、')}${unknown.length ? `；不认识 ${unknown.join('、')}` : ''}。可用的参数：${Object.keys(properties).join('、')}`
}

/** call = 打中心的 JSON 端点（lib.mjs 的 callVia）；without = 这种传输做不了的工具；instructions = 连上时告诉 AI 的话 */
export function rametServer({ call, without = [], instructions }) {
  let capsNow
  /** 这把凭证能用的工具与可叫的 agent。每次列工具都重新问一次中心：Genet 的那个进程跨很多轮常驻，机器会上下线
   *  （它每一轮开头列一次）；别的 agent 只在会话开始时列。调用工具时用最近一次列出的 */
  function loadCaps(fresh = false) {
    if (fresh || !capsNow) {
      capsNow = call('/api/ramet/tools')
        .then((r) => (r.ok && Array.isArray(r.json?.tools) ? { ...r.json, tools: r.json.tools.filter((t) => !without.includes(t)) } : FALLBACK))
        .catch(() => FALLBACK)
    }
    return capsNow
  }

  const server = new Server({ name: 'ramet', version: '1.1.0' }, { capabilities: { tools: {} }, ...(instructions ? { instructions } : {}) })

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const caps = await loadCaps(true)
    return { tools: ALL.filter((t) => caps.tools.includes(t.name)).map((t) => t.define(caps)) }
  })

  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const caps = await loadCaps()
    const tool = ALL.find((t) => t.name === req.params.name)
    if (!tool) throw new Error(`未知工具 ${req.params.name}`)
    if (!caps.tools.includes(tool.name)) return reply(`工具 ${tool.name} 在这个会话里不可用。`, true)
    const args = req.params.arguments ?? {}
    const wrong = wrongArgs(tool.define(caps).inputSchema, args)
    if (wrong) return reply(wrong, true)
    return tool.run(args, { call })
  })

  return server
}
