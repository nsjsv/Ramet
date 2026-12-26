// 权限变了，已经开着的连接也得跟着变：协同（看得到、写得进）、AI 事件流、终端都是连上时判一次，之后靠 live-access.ts 重判。
// 这里从用户的角度看：人被移出 / 降成只读 / 会话作废之后，他手上那条旧连接还能不能读到、写进东西。
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import type { HocuspocusProvider } from '@hocuspocus/provider'
import { base, connectDoc, insertUser, login, openDoc, pool, postJson, waitFor } from './agents/test-kit.js'

type Person = { id: string; cookie: string }

async function person(name: string, role: 'user' | 'admin' = 'user'): Promise<Person> {
  const id = await insertUser(name, role)
  return { id, cookie: await login(name) }
}

const call = (who: Person, method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', cookie: who.cookie }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })

async function team() {
  const alice = await person('alice', 'admin')
  const bob = await person('bob')
  const space = ((await (await postJson('/api/spaces', alice.cookie, { name: '团队' })).json()) as { id: string }).id
  await pool.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'member')", [space, bob.id])
  const page = ((await (await postJson('/api/pages', alice.cookie, { space_id: space, title: '周报' })).json()) as { id: string }).id
  return { alice, bob, space, page }
}

function write(p: HocuspocusProvider, text: string): void {
  const para = new Y.XmlElement('paragraph')
  para.insert(0, [new Y.XmlText(text)])
  p.document.getXmlFragment('prosemirror').push([para])
}
const read = (p: HocuspocusProvider): string => p.document.getXmlFragment('prosemirror').toString()

/** alice 写一句、bob 的旧连接写一句：等足够久之后，各自到没到对方那里 */
async function stillLinked(a: HocuspocusProvider, b: HocuspocusProvider): Promise<{ bobReads: boolean; bobWrites: boolean }> {
  write(a, '移出之后写的')
  write(b, 'bob 偷偷写的')
  await new Promise((r) => setTimeout(r, 700))
  return { bobReads: read(b).includes('移出之后写的'), bobWrites: read(a).includes('bob 偷偷写的') }
}

/** 做一件收回权限的事，再看 bob 早就开着的那条连接 */
async function after(change: (w: Awaited<ReturnType<typeof team>>) => Promise<Response>): Promise<{ bobReads: boolean; bobWrites: boolean }> {
  const w = await team()
  const a = await connectDoc(w.page, w.alice.cookie)
  const b = await connectDoc(w.page, w.bob.cookie)
  write(a, '都看得到')
  await waitFor(() => read(b).includes('都看得到'))
  expect((await change(w)).status).toBeLessThan(300)
  await new Promise((r) => setTimeout(r, 300))
  const seen = await stillLinked(a, b)
  a.destroy()
  b.destroy()
  return seen
}

describe('收回权限之后，早就开着的协同连接', () => {
  it('被移出空间：读不到新内容，也写不进去', async () => {
    expect(await after((w) => call(w.alice, 'DELETE', `/api/spaces/${w.space}/members/${w.bob.id}`))).toEqual({ bobReads: false, bobWrites: false })
  })

  it('降成只读：还看得到，写不进去', async () => {
    expect(await after((w) => call(w.alice, 'PATCH', `/api/spaces/${w.space}/members/${w.bob.id}`, { role: 'viewer' }))).toEqual({ bobReads: true, bobWrites: false })
  })

  it('账号被删：断开', async () => {
    expect(await after((w) => call(w.alice, 'DELETE', `/api/admin/users/${w.bob.id}`))).toEqual({ bobReads: false, bobWrites: false })
  })

  it('管理员重置密码：旧登录的连接断开', async () => {
    expect(await after((w) => call(w.alice, 'POST', `/api/admin/users/${w.bob.id}/password`, {}))).toEqual({ bobReads: false, bobWrites: false })
  })

  it('自己退出登录：这次登录的连接断开', async () => {
    expect(await after((w) => call(w.bob, 'POST', '/api/auth/logout', {}))).toEqual({ bobReads: false, bobWrites: false })
  })
})

describe('连上的那一刻', () => {
  // 协同库收到令牌消息就去建连接，不等 onConnect 里查库的判定：页面正有人开着时，抢跑的连接能读到全文、写进东西
  it('页面正有人开着：外人、只读成员带着令牌来，照样读不到、写不进', async () => {
    const w = await team()
    const dave = await person('dave')
    const vic = await person('vic')
    await pool.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'viewer')", [w.space, vic.id])
    const a = await connectDoc(w.page, w.alice.cookie)
    write(a, '团队的内容')
    await new Promise((r) => setTimeout(r, 200))
    const outsider = openDoc(w.page, dave.cookie)
    write(outsider, 'dave 塞进来的')
    const viewer = openDoc(w.page, vic.cookie)
    write(viewer, 'vic 塞进来的')
    await waitFor(() => read(viewer).includes('团队的内容'))
    await new Promise((r) => setTimeout(r, 500))
    expect(read(outsider)).not.toContain('团队的内容')
    expect(read(a)).not.toContain('塞进来的')
    for (const p of [a, outsider, viewer]) p.destroy()
  })
})

describe('AI 事件流', () => {
  it('被移出空间后流会关掉，重连是 404', async () => {
    const w = await team()
    const res = await call(w.bob, 'GET', `/api/pages/${w.page}/agent-events`)
    expect(res.status).toBe(200)
    const reader = res.body!.getReader()
    const ended = (async () => {
      while (!(await reader.read()).done);
      return true
    })()
    await call(w.alice, 'DELETE', `/api/spaces/${w.space}/members/${w.bob.id}`)
    expect(await Promise.race([ended, new Promise((r) => setTimeout(() => r(false), 2000))])).toBe(true)
    expect((await call(w.bob, 'GET', `/api/pages/${w.page}/agent-events`)).status).toBe(404)
  })
})
