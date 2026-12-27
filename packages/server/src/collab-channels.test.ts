// 一条连接里的多条通道：浏览器用的那一半（ChannelPool + 协同库的 provider）连上真的服务端，从用户的角度看。
import { connect } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import * as Y from 'yjs'
import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import { Channel, ChannelPool, CHANNELS_URL, decodeFrame, encodeFrame, type Wire } from '@ramet/shared/collab-channels'
import { base, insertUser, login, pool as db, postJson, s, waitFor } from './agents/test-kit.js'

type Person = { id: string; cookie: string }
/** 一个标签页：共用一条连接，记下拨了几次 */
type Tab = { open(name: string): HocuspocusProvider; docs: HocuspocusProvider[]; wires: WebSocket[]; codes: number[] }
const tabs: Tab[] = []

async function person(name: string, role: 'user' | 'admin' = 'user'): Promise<Person> {
  return { id: await insertUser(name, role), cookie: await login(name) }
}

function tab(who: Person): Tab {
  const wires: WebSocket[] = []
  const codes: number[] = []
  const channels = new ChannelPool(() => {
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}${CHANNELS_URL}`, { headers: { cookie: who.cookie } })
    ws.on('error', () => undefined)
    wires.push(ws)
    return ws as unknown as Wire
  })
  class PooledSocket extends Channel {
    constructor() {
      super(channels)
    }
  }
  const made: Tab = {
    docs: [],
    wires,
    codes,
    open(name) {
      const websocketProvider = new HocuspocusProviderWebsocket({ url: CHANNELS_URL, WebSocketPolyfill: PooledSocket as unknown as typeof WebSocket, delay: 50, minDelay: 50 })
      const provider = new HocuspocusProvider({ websocketProvider, name, broadcast: false })
      provider.on('close', ({ event }: { event: { code: number } }) => codes.push(event.code))
      provider.on('destroy', () => {
        websocketProvider.shouldConnect = false
        if (websocketProvider.webSocket?.readyState === WebSocket.OPEN) websocketProvider.on('close', () => websocketProvider.destroy())
        else queueMicrotask(() => websocketProvider.destroy())
      })
      made.docs.push(provider)
      return provider
    },
  }
  tabs.push(made)
  return made
}

afterEach(() => {
  for (const t of tabs.splice(0)) {
    for (const p of t.docs) p.destroy()
    for (const ws of t.wires) ws.terminate()
  }
})

const send = (who: Person, method: string, path: string, body?: unknown): Promise<Response> =>
  fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', cookie: who.cookie }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })

async function team() {
  const alice = await person('alice', 'admin')
  const bob = await person('bob')
  const space = ((await (await postJson('/api/spaces', alice.cookie, { name: '团队' })).json()) as { id: string }).id
  await db.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'member')", [space, bob.id])
  const page = async (title: string): Promise<string> => `page:${((await (await postJson('/api/pages', alice.cookie, { space_id: space, title })).json()) as { id: string }).id}`
  return { alice, bob, space, weekly: await page('周报'), plan: await page('计划') }
}

function write(p: HocuspocusProvider, text: string): void {
  const para = new Y.XmlElement('paragraph')
  para.insert(0, [new Y.XmlText(text)])
  p.document.getXmlFragment('prosemirror').push([para])
}
const read = (p: HocuspocusProvider): string => p.document.getXmlFragment('prosemirror').toString()

describe('一条连接里开几份文档', () => {
  it('只拨一次号，各看各的；同一页开两处互不顶掉', async () => {
    const w = await team()
    const alice = tab(w.alice)
    const bob = tab(w.bob)
    const weekly = alice.open(w.weekly)
    const again = alice.open(w.weekly)
    const plan = alice.open(w.plan)
    const bobs = bob.open(w.weekly)
    write(weekly, '周报的内容')
    write(plan, '计划的内容')
    await waitFor(() => read(bobs).includes('周报的内容') && read(again).includes('周报的内容'))
    expect(read(bobs)).not.toContain('计划的内容')
    again.destroy()
    write(bobs, 'bob 接着写')
    await waitFor(() => read(weekly).includes('bob 接着写'))
    expect(alice.wires).toHaveLength(1)
  })

  it('写完马上离开，最后一笔也在；离开以后不留空连接', async () => {
    const w = await team()
    const alice = tab(w.alice)
    const plan = alice.open(w.plan)
    await waitFor(() => plan.synced)
    const weekly = alice.open(w.weekly)
    write(weekly, '还没连上就写的')
    await waitFor(() => weekly.synced)
    write(weekly, '临走写的')
    weekly.destroy()
    await new Promise((r) => setTimeout(r, 300))
    const later = tab(w.bob).open(w.weekly)
    await waitFor(() => later.synced)
    expect(read(later)).toContain('还没连上就写的')
    expect(read(later)).toContain('临走写的')
    expect(alice.wires).toHaveLength(1)
    plan.destroy()
    await waitFor(() => alice.wires[0]!.readyState === WebSocket.CLOSED)
    await new Promise((r) => setTimeout(r, 300))
    expect(alice.wires).toHaveLength(1)
  })
})

describe('权限按文档算', () => {
  it('一份被拒，别的照常；给了权限之后同一条连接上能再打开', async () => {
    const w = await team()
    const dave = await person('dave')
    const own = ((await (await postJson('/api/spaces', dave.cookie, { name: '自己的' })).json()) as { id: string }).id
    const mine = `page:${((await (await postJson('/api/pages', dave.cookie, { space_id: own })).json()) as { id: string }).id}`
    const t = tab(dave)
    const ok = t.open(mine)
    await waitFor(() => ok.synced)
    const refused = t.open(w.weekly)
    await waitFor(() => t.codes.includes(4403))
    refused.destroy()
    expect(ok.synced).toBe(true)
    await db.query("INSERT INTO space_members (space_id, user_id, role) VALUES ($1, $2, 'member')", [w.space, dave.id])
    const allowed = t.open(w.weekly)
    await waitFor(() => allowed.synced)
    expect(t.wires).toHaveLength(1)
  })

  it('降成只读：只有那一份重连，还看得到、写不进去', async () => {
    const w = await team()
    const t = tab(w.bob)
    const control = t.open('control:global')
    const bobs = t.open(w.weekly)
    const alices = tab(w.alice).open(w.weekly)
    await waitFor(() => control.synced && bobs.synced && alices.synced)
    let controlDropped = false
    control.on('close', () => (controlDropped = true))
    expect((await send(w.alice, 'PATCH', `/api/spaces/${w.space}/members/${w.bob.id}`, { role: 'viewer' })).status).toBeLessThan(300)
    await waitFor(() => t.codes.includes(4205))
    write(alices, '之后写的')
    write(bobs, 'bob 偷偷写的')
    await waitFor(() => read(bobs).includes('之后写的'))
    await new Promise((r) => setTimeout(r, 300))
    expect(read(alices)).not.toContain('bob 偷偷写的')
    expect(controlDropped).toBe(false)
    expect(t.wires).toHaveLength(1)
  })

  it('退出登录：整条断开，不再重连', async () => {
    const w = await team()
    const t = tab(w.bob)
    const docs = [t.open('control:global'), t.open(w.weekly)]
    await waitFor(() => docs.every((p) => p.synced))
    await send(w.bob, 'POST', '/api/auth/logout', {})
    await waitFor(() => t.codes.length === 2)
    expect(t.codes).toEqual([4401, 4401])
    await new Promise((r) => setTimeout(r, 300))
    expect(t.wires).toHaveLength(1)
  })
})

describe('连接断了', () => {
  it('所有文档一起接上，只多拨一次；断线时写的补上去', async () => {
    const w = await team()
    const t = tab(w.alice)
    const docs = [t.open('control:global'), t.open(w.weekly), t.open(w.plan)]
    await waitFor(() => docs.every((p) => p.synced))
    t.wires[0]!.terminate()
    write(docs[1]!, '断线时写的')
    await waitFor(() => t.codes.length === 3 && docs.every((p) => p.synced))
    expect(t.wires).toHaveLength(2)
    const bobs = tab(w.bob).open(w.weekly)
    await waitFor(() => read(bobs).includes('断线时写的'))
  })
})

it('通道连接不另开路径：代理和 CDN 只放行 /collab', () => {
  expect(new URL(CHANNELS_URL, 'http://ramet').pathname).toBe('/collab')
})

describe('对方乱发', () => {
  const raw = async (who: Person, path: string): Promise<WebSocket> => {
    const ws = new WebSocket(`ws://127.0.0.1:${s.port}${path}`, { headers: { cookie: who.cookie } })
    ws.on('error', () => undefined)
    await new Promise((r) => ws.on('open', r))
    return ws
  }
  const closed = (ws: WebSocket): Promise<number> => new Promise((r) => ws.on('close', r))

  it.each(['/collab', CHANNELS_URL])('%s 收到不合协议的 ws 帧：只断它自己，服务端还在', async (path) => {
    const alice = await person('alice', 'admin')
    const ws = await raw(alice, path)
    const gone = closed(ws)
    // 保留位全置上：ws 库会按协议错误处理
    ;(ws as unknown as { _socket: { write(b: Buffer): void } })._socket.write(Buffer.from([0xf2, 0x80, 0, 0, 0, 0]))
    await gone
    expect((await send(alice, 'GET', '/api/spaces')).status).toBe(200)
  })

  it.each([CHANNELS_URL, '/term', '/connector'])('%s 握手到一半对方就断了：服务端还在', async (path) => {
    const alice = await person('alice', 'admin')
    for (let i = 0; i < 20; i++) {
      const half = connect(s.port, '127.0.0.1')
      half.on('error', () => undefined)
      await new Promise((r) => half.on('connect', r))
      half.write(`GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${s.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: ${alice.cookie}\r\n\r\n`)
      await new Promise((r) => setTimeout(r, i % 3))
      half.resetAndDestroy()
    }
    await new Promise((r) => setTimeout(r, 100))
    expect((await send(alice, 'GET', '/api/spaces')).status).toBe(200)
  })

  it('认不得的帧、重复的通道编号：断开', async () => {
    const alice = await person('alice', 'admin')
    const short = await raw(alice, CHANNELS_URL)
    const shortGone = closed(short)
    short.send(Buffer.from([9]))
    expect(await shortGone).toBe(1002)
    const twice = await raw(alice, CHANNELS_URL)
    const twiceGone = closed(twice)
    twice.send(encodeFrame({ kind: 'open', id: 1 }))
    twice.send(encodeFrame({ kind: 'open', id: 1 }))
    expect(await twiceGone).toBe(1002)
  })

  it('帧来回一样', () => {
    const data = new Uint8Array([1, 2, 3])
    for (const frame of [{ kind: 'open', id: 7 }, { kind: 'message', id: 4_000_000_000, data }, { kind: 'close', id: 1, code: 4403, reason: '没有权限' }] as const) {
      expect(decodeFrame(encodeFrame(frame))).toEqual(frame)
    }
    expect(decodeFrame(new Uint8Array([2, 0, 0, 0, 1]))).toBeNull()
  })
})
