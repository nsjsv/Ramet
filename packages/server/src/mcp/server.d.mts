import type { Server } from '@modelcontextprotocol/sdk/server/index.js'
import type { CenterCall } from './lib.mjs'

export function rametServer(options: { call: CenterCall; without?: readonly string[]; instructions?: string }): Server
