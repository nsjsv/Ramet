// ---------- 外部 AI 的登记（动态注册，RFC 7591） ----------
// client_id 就是登记的内容本身（名字 + 回调地址），服务端不存：注册是公开的，存一张表只会被灌满；清理旧行又会让 AI 手里
// 存着的 client_id 失效，人卡在授权页上。它不是凭证：伪造一个和公开注册一个没有区别，真正的闸门是授权页上那个人点不点允许。

/** 名字只用来给人看，太长的截掉 */
const NAME_MAX = 60
const REDIRECTS_MAX = 10
const REDIRECT_LENGTH_MAX = 500
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]']

export type AiClient = { name: string; redirectUris: string[] }

const isLoopback = (url: URL): boolean => url.protocol === 'http:' && LOOPBACK.includes(url.hostname)

/** 授权完要把浏览器带去的地址：https，或者 AI 在自己那台机器上临时开的 http 回环端口。
 *  别的协议不收：授权页会直接跳过去，javascript: 之类等于在 Ramet 里执行对方的脚本 */
function redirectUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > REDIRECT_LENGTH_MAX || !URL.canParse(raw)) return null
  const url = new URL(raw)
  return (url.protocol === 'https:' || isLoopback(url)) && !url.hash && !url.username && !url.password ? url : null
}

/** 注册请求 → 登记；回调地址有一个不合格就整个不收 */
export function parseRegistration(body: unknown): AiClient | null {
  if (typeof body !== 'object' || body === null) return null
  const { client_name: name, redirect_uris: uris } = body as { client_name?: unknown; redirect_uris?: unknown }
  if (!Array.isArray(uris) || uris.length === 0 || uris.length > REDIRECTS_MAX || !uris.every((u) => redirectUrl(u))) return null
  // 控制字符和改变书写方向的字符能让名字显示成别的样子
  const shown = typeof name === 'string' ? name.replace(/[\p{C}\s]+/gu, ' ').trim() : ''
  return { name: [...shown].slice(0, NAME_MAX).join('') || '没有名字的 AI', redirectUris: uris as string[] }
}

export function clientIdOf(client: AiClient): string {
  return Buffer.from(JSON.stringify({ client_name: client.name, redirect_uris: client.redirectUris })).toString('base64url')
}

export function clientOf(clientId: string): AiClient | null {
  try {
    return parseRegistration(JSON.parse(Buffer.from(clientId, 'base64url').toString('utf8')))
  } catch {
    return null // 不是我们发出去的样子
  }
}

/** 申请里的回调地址是不是登记过的。回环地址不比端口：AI 每次临时开一个（RFC 8252 7.3） */
export function registeredRedirect(client: AiClient, raw: string): URL | null {
  const asked = redirectUrl(raw)
  if (!asked) return null
  const same = (registered: URL): boolean => {
    if (!isLoopback(asked) || !isLoopback(registered)) return registered.href === asked.href
    return registered.hostname === asked.hostname && registered.pathname === asked.pathname && registered.search === asked.search
  }
  return client.redirectUris.some((u) => same(new URL(u))) ? asked : null
}
