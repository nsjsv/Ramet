// ---------- 外部 AI 的连接与令牌 ----------
// 访问令牌短、续期令牌长，每续一次两个都换新的。令牌原文只在发出去那一刻出现，库里是 sha256。

import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import { withTransaction } from '../db.js'

const ACCESS_TTL_SEC = 3600
const REFRESH_TTL_SEC = 90 * 24 * 3600
/** 换掉的续期令牌还认多久：同一台机器上几个会话共用一份令牌，会同时来续 */
const REPLACED_GRACE_SEC = 60

export type Tokens = { access_token: string; token_type: 'Bearer'; expires_in: number; refresh_token: string }
export type McpConnection = { id: string; userId: string; spaceId: string }
export type McpConnectionInfo = { id: string; name: string; space: { id: string; name: string }; createdAt: string; lastUsedAt: string | null }

const INSERT_CONNECTION = 'INSERT INTO mcp_connections (id, user_id, space_id, client_id, client_name) VALUES ($1, $2, $3, $4, $5)'
const INSERT_TOKEN = `INSERT INTO mcp_tokens (hash, connection_id, kind, expires_at)
  VALUES ($1, $2, $3, now() + make_interval(secs => $4))`
const SELECT_REFRESH = `SELECT t.connection_id, t.replaced_at < now() - make_interval(secs => $3) AS stolen
  FROM mcp_tokens t JOIN mcp_connections c ON c.id = t.connection_id
  WHERE t.hash = $1 AND t.kind = 'refresh' AND t.expires_at > now() AND c.client_id = $2
  FOR UPDATE OF t`
const MARK_REPLACED = 'UPDATE mcp_tokens SET replaced_at = coalesce(replaced_at, now()) WHERE hash = $1'
const DELETE_EXPIRED = 'DELETE FROM mcp_tokens WHERE connection_id = $1 AND expires_at <= now()'
const DELETE_CONNECTION = 'DELETE FROM mcp_connections WHERE id = $1'
// 令牌全过期的连接再也用不了，不留在列表里
const LIVE = 'EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.connection_id = c.id AND t.expires_at > now())'
const DELETE_DEAD = `DELETE FROM mcp_connections c WHERE c.user_id = $1 AND NOT ${LIVE}`
const SELECT_BY_ACCESS = `SELECT c.id, c.user_id, c.space_id FROM mcp_tokens t JOIN mcp_connections c ON c.id = t.connection_id
  WHERE t.hash = $1 AND t.kind = 'access' AND t.expires_at > now()`
// 一分钟记一次就够给人看，不必每个请求都写库
const TOUCH = "UPDATE mcp_connections SET last_used_at = now() WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '1 minute')"
const DELETE_BY_TOKEN = 'DELETE FROM mcp_connections WHERE id = (SELECT connection_id FROM mcp_tokens WHERE hash = $1)'
const SELECT_MINE = `SELECT c.id, c.client_name, c.space_id, s.name AS space_name, c.created_at, c.last_used_at
  FROM mcp_connections c JOIN spaces s ON s.id = c.space_id
  WHERE c.user_id = $1 AND ${LIVE} ORDER BY coalesce(c.last_used_at, c.created_at) DESC, c.id`
const DELETE_MINE = 'DELETE FROM mcp_connections WHERE id = $1 AND user_id = $2'

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex')

async function issue(client: PoolClient, connectionId: string): Promise<Tokens> {
  const access = randomBytes(32).toString('base64url')
  const refresh = randomBytes(32).toString('base64url')
  await client.query(INSERT_TOKEN, [hashOf(access), connectionId, 'access', ACCESS_TTL_SEC])
  await client.query(INSERT_TOKEN, [hashOf(refresh), connectionId, 'refresh', REFRESH_TTL_SEC])
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL_SEC, refresh_token: refresh }
}

export function createConnection(pool: Pool, input: { userId: string; spaceId: string; clientId: string; clientName: string }): Promise<Tokens> {
  return withTransaction(pool, async (client) => {
    await client.query(DELETE_DEAD, [input.userId])
    const id = randomUUID()
    await client.query(INSERT_CONNECTION, [id, input.userId, input.spaceId, input.clientId, input.clientName])
    return issue(client, id)
  })
}

/** 续期：发一对新的，手上这个作废。不认识、过期、不是这个 AI 的 = null。
 *  早就换掉的又有人拿来用，说明有两个人握着同一条授权，分不清哪个是本人，整条删掉让本人重新授权 */
export function refreshTokens(pool: Pool, refreshToken: string, clientId: string): Promise<Tokens | null> {
  const hash = hashOf(refreshToken)
  return withTransaction(pool, async (client) => {
    const found = (await client.query<{ connection_id: string; stolen: boolean | null }>(SELECT_REFRESH, [hash, clientId, REPLACED_GRACE_SEC])).rows[0]
    if (!found) return null
    if (found.stolen) {
      await client.query(DELETE_CONNECTION, [found.connection_id])
      return null
    }
    await client.query(MARK_REPLACED, [hash])
    await client.query(DELETE_EXPIRED, [found.connection_id])
    return issue(client, found.connection_id)
  })
}

/** 访问令牌 → 哪条连接；无效 = null */
export async function connectionOf(pool: Pool, accessToken: string): Promise<McpConnection | null> {
  const row = (await pool.query<{ id: string; user_id: string; space_id: string }>(SELECT_BY_ACCESS, [hashOf(accessToken)])).rows[0]
  if (!row) return null
  await pool.query(TOUCH, [row.id])
  return { id: row.id, userId: row.user_id, spaceId: row.space_id }
}

/** AI 那边退出登录：手上哪个令牌都行，整条连接一起作废 */
export async function revokeByToken(pool: Pool, token: string): Promise<void> {
  await pool.query(DELETE_BY_TOKEN, [hashOf(token)])
}

export async function listConnections(pool: Pool, userId: string): Promise<McpConnectionInfo[]> {
  const { rows } = await pool.query<{ id: string; client_name: string; space_id: string; space_name: string; created_at: Date; last_used_at: Date | null }>(SELECT_MINE, [userId])
  return rows.map((r) => ({
    id: r.id,
    name: r.client_name,
    space: { id: r.space_id, name: r.space_name },
    createdAt: r.created_at.toISOString(),
    lastUsedAt: r.last_used_at?.toISOString() ?? null,
  }))
}

/** 断开自己的一条连接；不是自己的 / 没有 = false */
export async function deleteOwnConnection(pool: Pool, userId: string, id: string): Promise<boolean> {
  return ((await pool.query(DELETE_MINE, [id, userId])).rowCount ?? 0) > 0
}
