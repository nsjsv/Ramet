#!/usr/bin/env node
// ---------- AI 侧的 Ramet MCP 进程（stdio，纯 JS） ----------
// 由 agent 按驱动交给它的 MCP 配置拉起（claude / codex / pi 是 agent 自己拉，omp 是驱动拉起后当宿主工具转接）。这个进程不连 Postgres、不读任何配置文件：
// 只有两个环境变量，中心地址与一把凭证（见 page-read.ts；凭证绑着哪一页上的哪个 agent）。工具与分发在 server.mjs。
//
// 纯 JS：本地与 connector 两侧都用 process.execPath 直跑本文件，不依赖 tsx、工作目录、tsconfig
// （connector 那台机器只有 node，整个 mcp/ 目录随代码一起在）。

import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { callVia, overNetwork } from './lib.mjs'
import { rametServer } from './server.mjs'

await rametServer({ call: callVia(overNetwork) }).connect(new StdioServerTransport())
