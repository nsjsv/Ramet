/** 中心端点的一次应答（lib.mjs 的 callVia） */
export type CenterReply = { status: number; ok: boolean; json: any; raw: string }
export type CenterCall = (path: string, init?: { method?: string; body?: unknown }) => Promise<CenterReply>

export function callVia(send: (path: string, init: RequestInit) => Response | Promise<Response>): CenterCall
