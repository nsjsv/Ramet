// 外部 AI 授权登录的客户端（对应 server mcp-connect/oauth-routes.ts）。
// 申请就是授权页地址栏里的查询串，每一步都原样交回去由服务端重新核对，这里不解析也不改。
import { request } from '../api'

export interface AiRequest {
  name: string
  /** 授权交给哪个地址（host） */
  returnsTo: string
}

export interface McpConnectionInfo {
  id: string
  name: string
  space: { id: string; name: string }
  createdAt: string
  lastUsedAt: string | null
}

const post = <T>(path: string, body: unknown): Promise<T> => request<T>(path, { method: 'POST', body: JSON.stringify(body) })

export const mcpConnectApi = {
  request: (query: string) => request<AiRequest>(`/api/oauth/request${query}`),
  /** 返回浏览器接着要去的地址 */
  approve: (query: string, spaceId: string) => post<{ redirect: string }>('/api/oauth/approve', { query, spaceId }),
  deny: (query: string) => post<{ redirect: string }>('/api/oauth/deny', { query }),
  list: () => request<McpConnectionInfo[]>('/api/me/mcp-connections'),
  disconnect: (id: string) => request<unknown>(`/api/me/mcp-connections/${id}`, { method: 'DELETE' }),
}
