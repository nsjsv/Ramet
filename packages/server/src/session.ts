// ---------- 登录会话 ----------
// 令牌只在浏览器的 cookie 里，库里存它的哈希：库的备份流出去，也没法拿它冒充谁登录。令牌是 32 字节随机数，不用加盐。
// 有效期由库里的创建时间说了算，不靠浏览器自己丢掉 cookie；过期的行每小时清一次。

import { createHash, randomBytes } from 'node:crypto'
import type { Pool, PoolClient } from 'pg'

export const SESSION_COOKIE = 'ramet_session'
/** 30 天，过期即重新登录，不做滚动续期 */
export const SESSION_MAX_AGE = 30 * 24 * 3600

/** 会话行（s = 别名）还在有效期内 */
export const sessionAliveSql = (s: string): string => `${s}.created_at::timestamptz > now() - interval '${SESSION_MAX_AGE} seconds'`

/** 令牌在库里的样子（sessions.token） */
export const sessionKey = (token: string): string => createHash('sha256').update(token).digest('base64url')

/** 存过明文令牌（64 位十六进制）的旧库改成存哈希：浏览器手里的 cookie 照样能用。哈希是 43 个字符，不会改第二遍 */
export const HASH_OLD_SESSIONS = `UPDATE sessions
  SET token = translate(rtrim(encode(sha256(convert_to(token, 'UTF8')), 'base64'), '='), '+/', '-_') WHERE length(token) = 64`

/** Hono 请求与 ws 裸升级请求共用这一个解析，不引 cookie 库 */
function parseCookies(header: string | undefined): Record<string, string> {
  const jar: Record<string, string> = {}
  for (const part of header?.split(';') ?? []) {
    const eq = part.indexOf('=')
    if (eq === -1) continue
    const raw = part.slice(eq + 1).trim()
    let value = raw
    try {
      // 畸形 % 序列会让 decodeURIComponent 抛 URIError：按原值兜底，会话查询 miss 走 401，不能变 500
      value = decodeURIComponent(raw)
    } catch {
      // 保留原值
    }
    jar[part.slice(0, eq).trim()] = value
  }
  return jar
}

/** 请求带的那次登录（库里的样子）；没带 = 空串，不等于任何一行 */
export function sessionOf(cookieHeader: string | undefined): string {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE]
  return token ? sessionKey(token) : ''
}

/** 新开一次登录，返回给浏览器的令牌 */
export async function createSession(pool: Pool, userId: string): Promise<string> {
  const token = randomBytes(32).toString('hex')
  await pool.query('INSERT INTO sessions (token, user_id) VALUES ($1, $2)', [sessionKey(token), userId])
  return token
}

export async function endSession(pool: Pool, session: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE token = $1', [session])
}

/** 除了 keep 这一次，这个人别的登录全部作废（空串 = 一个不留） */
export async function endOtherSessions(db: Pool | PoolClient, userId: string, keep: string): Promise<void> {
  await db.query('DELETE FROM sessions WHERE user_id = $1 AND token <> $2', [userId, keep])
}

export async function pruneSessions(pool: Pool): Promise<void> {
  await pool.query(`DELETE FROM sessions s WHERE NOT ${sessionAliveSql('s')}`)
}
