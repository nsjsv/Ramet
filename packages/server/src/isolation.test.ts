/* ---------- 隔离矩阵：注册过的每一个接口，换几种不该看到的人各打一遍 ----------
 * 接口清单从 Hono 现取，新加的接口自动进来，不用记得补。请求带的 id 全是真的（别人的页、合集、行、评论、版本……），所以 2xx 就是漏了。
 * 三种人：别的空间的人对着团队的公共页；同一个空间的同事对着我的私人页；只读成员对着公共页（能看，不能写）。
 * 400 不算过：说明参数在判权限之前就不对，这一格没测到，把它要的参数补进 BODY / QUERY。 */
import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { mintPageToken } from './page-read.js'
import { base, insertUser, login, pool, postJson, s } from './agents/test-kit.js'

type Person = { id: string; cookie: string }
type Things = { space: string; page: string; collection: string; row: string; prop: string; snapshot: string; thread: string; comment: string; skill: string; board: string; folder: string; automation: string; secret: string }

async function person(name: string): Promise<Person> {
  const id = await insertUser(name)
  return { id, cookie: await login(name) }
}

async function made<T>(res: Promise<Response>): Promise<T> {
  const r = await res
  const text = await r.text()
  expect(r.ok, `${r.url} ${text}`).toBe(true)
  return JSON.parse(text) as T
}

/** who 在 space 里建一整套东西；private = 都在私人区。名字里都带 secret，漏出去看得见 */
async function furnish(who: Person, space: string, isPrivate: boolean): Promise<Things> {
  const secret = `机密${randomUUID().slice(0, 8)}`
  const post = <T,>(path: string, body: unknown): Promise<T> => made<T>(postJson(path, who.cookie, body))
  const page = (await post<{ id: string }>('/api/pages', { space_id: space, private: isPrivate, title: secret })).id
  await pool.query('UPDATE pages SET page_comments = true WHERE id = $1', [page])
  const collection = (await post<{ id: string }>('/api/collections', { id: randomUUID(), space_id: space, parent_id: page, title: secret })).id
  const row = (await post<{ id: string }>(`/api/collections/${collection}/rows`, { title: secret })).id
  const { schema } = await made<{ schema: { props: Array<{ id: string }> } }>(fetch(`${base}/api/collections/${collection}/schema`, { headers: { cookie: who.cookie } }))
  const { thread } = await post<{ thread: { id: string; comments: Array<{ id: string }> } }>(`/api/pages/${page}/comments`, { kind: 'page', body: secret })
  const snapshot = (await post<{ id: string }>(`/api/pages/${page}/snapshots`, {})).id
  const tree = await post<{ board: { id: string } }>(`/api/spaces/${space}/dir-tree`, {})
  const folder = (await post<{ id: string }>(`/api/boards/${tree.board.id}/folders`, { name: '目录' })).id
  const skill = (await post<{ id: string }>('/api/skills', { spaceId: space, name: `skill-${randomUUID().slice(0, 8)}`, description: 'skill 全队共用，没有私人的' })).id
  const { automation } = await post<{ automation: { id: string } }>('/api/me/automations', {
    name: secret, source: 'page_watch', config: { page, quiet: 10 }, actions: [{ type: 'notify', to: [who.id], text: secret }],
  })
  return { space, page, collection, row, prop: schema.props[0]!.id, snapshot, thread: thread.id, comment: thread.comments[0]!.id, skill, board: tree.board.id, folder, automation: automation.id, secret }
}

type Route = { method: string; path: string }

/** 不按「某个人的东西」判的：登录前就能用的、认密钥不认人的、只问自己的事而且参数里没有别人的 id 的 */
const NOT_ABOUT_PAGES = /^\/(mcp|\.well-known|api\/(admin|auth|setup|oauth|public|hooks|connector|connect|push|debug|quick|link-preview|invites|me|inbox))(\/|$)/

function routes(): Route[] {
  const seen = new Map<string, Route>()
  for (const { method, path } of s.routes()) if (method !== 'ALL' && !path.includes('*') && !NOT_ABOUT_PAGES.test(path)) seen.set(`${method} ${path}`, { method, path })
  return [...seen.values()]
}

/** 第一个 id 指什么看路径开头，后面的看参数名 */
function fill(path: string, t: Things, target: Person): string {
  const first = path.startsWith('/api/collections/') || path.startsWith('/api/ramet/collections/') ? t.collection
    : /^\/api\/(ramet\/)?spaces\//.test(path) ? t.space
    : path.startsWith('/api/skills/') ? t.skill
    : path.startsWith('/api/boards/') ? t.board
    : path.startsWith('/api/folders/') ? t.folder
    : path.startsWith('/api/automations/') ? t.automation
    : t.page
  const named: Record<string, string> = { rowId: t.row, propId: t.prop, sid: t.snapshot, tid: t.thread, cid: t.comment, userId: target.id }
  let n = 0
  return path.replace(/:(\w+)(\{[^}]*\})?/g, (_, name: string) => named[name] ?? (n++ === 0 ? first : 'x'))
}

function send(who: Person, route: Route, t: Things, target: Person): Promise<Response> {
  const path = fill(route.path, t, target)
  const body = {
    title: 'x', name: 'x', text: 'x', body: 'x', content: 'x', kind: 'page', level: 'edit', role: 'member', type: 'page', prompt: 'x', query: t.secret, plan: 'x', agent: 'x', task: 'x', thread: t.thread, resolved: true,
    ids: [t.page], rowIds: [t.row], after: null, props: {}, set: {}, rows: [{ rowId: t.row, title: 'x' }], items: [], ops: [{ op: path.endsWith('/edit') ? 'replace' : 'rename', title: 'x', old: '', new: 'x' }], target: t.collection,
    id: randomUUID(), pageId: t.page, page_id: t.page, page: t.page, blockId: null, spaceId: t.space, space_id: t.space, collectionId: t.collection, parentId: t.page, parent_id: t.page,
    url: 'https://github.com/a/b', published: true, membersInvite: true, limit: 1, enabled: true, username: 'x',
  }
  const query = new URLSearchParams({ q: t.secret, spaceId: t.space, space_id: t.space, agent: 'x', path: 'x', url: 'https://example.com' })
  const bodyless = route.method === 'GET' || route.method === 'HEAD'
  return fetch(`${base}${path}?${query}`, {
    method: route.method,
    headers: { cookie: who.cookie, authorization: `Bearer ${mintPageToken(who.id, 'x')}`, ...(bodyless ? {} : { 'content-type': 'application/json' }) },
    ...(bodyless ? {} : { body: JSON.stringify(body) }),
  })
}

/** 整张表打一遍，返回不对的格子 */
async function audit(who: Person, t: Things, target: Person, rows: Route[], fine: (status: number, route: Route) => boolean): Promise<string[]> {
  const wrong: string[] = []
  for (const route of rows) {
    const res = await send(who, route, t, target)
    const streaming = res.headers.get('content-type')?.startsWith('text/event-stream')
    const text = streaming ? '' : await res.text()
    if (streaming) await res.body?.cancel()
    if (!fine(res.status, route)) wrong.push(`${route.method} ${route.path} → ${res.status} ${text.slice(0, 120)}`)
    else if (text.includes(t.secret)) wrong.push(`${route.method} ${route.path} → ${res.status}，里面有不该看到的名字`)
  }
  return wrong
}

const refused = (status: number): boolean => status === 403 || status === 404
const aboutOne = (r: Route): boolean => r.path.includes('/:')

async function team() {
  const [alice, bob, vic, dave] = [await person('alice'), await person('bob'), await person('vic'), await person('dave')]
  const space = (await made<{ id: string }>(postJson('/api/spaces', alice.cookie, { name: '团队' }))).id
  await pool.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'member'), ($1, $3, 'viewer')", [space, bob.id, vic.id])
  return { alice, bob, vic, dave, space }
}

describe('每个接口都拦得住不该看到的人', () => {
  it('别的空间的人：带着真的 id 也全是 403 / 404，列表和搜索里什么都没有', async () => {
    const w = await team()
    const t = await furnish(w.alice, w.space, false)
    expect(await audit(w.dave, t, w.alice, routes().filter(aboutOne), refused)).toEqual([])
    expect(await audit(w.dave, t, w.alice, routes().filter((r) => !aboutOne(r) && r.method === 'GET'), () => true)).toEqual([])
  }, 60_000)

  it('同一个空间的同事：碰不到我的私人页和它下面的合集、行、评论、版本', async () => {
    const w = await team()
    const t = await furnish(w.alice, w.space, true)
    const mine = routes().filter((r) => aboutOne(r) && [t.page, t.collection, t.thread, t.comment, t.automation].some((id) => fill(r.path, t, w.alice).includes(id)))
    expect(mine.length).toBeGreaterThan(80)
    expect(await audit(w.bob, t, w.alice, mine, refused)).toEqual([])
    expect(await audit(w.bob, t, w.alice, routes().filter((r) => !aboutOne(r) && r.method === 'GET'), () => true)).toEqual([])
  }, 60_000)

  it('只读成员：公共页能看不能写；能做的只有评论、标成看过（终端认机器的授权，不认页面的角色）', async () => {
    const w = await team()
    const t = await furnish(w.alice, w.space, false)
    const MAY = ['POST /api/pages/:id/comments', 'POST /api/comment-threads/:tid/replies', 'POST /api/comment-threads/:tid/resolve', 'POST /api/comment-threads/:tid/read']
    const writes = routes().filter((r) => aboutOne(r) && r.method !== 'GET' && !r.path.includes('/project/pty') && !MAY.includes(`${r.method} ${r.path}`))
    const wrong: string[] = []
    for (const route of writes) {
      const res = await send(w.vic, route, t, w.alice)
      if (!refused(res.status)) wrong.push(`${route.method} ${route.path} → ${res.status} ${(await res.text()).slice(0, 120)}`)
    }
    expect(wrong).toEqual([])
  }, 60_000)
})
