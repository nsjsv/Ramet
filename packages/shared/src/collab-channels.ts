// ---------- 一条协同连接里的多条通道 ----------
// 浏览器对同一个主机同一时间只让一条 WebSocket 在握手，每份文档各连一条就得排队，远的线路上一次握手要一两秒。
// 所以浏览器只连一条，里面按编号分通道。一条通道顶原来的一条连接：各自开、各自关、各自带关闭码，拒绝一份文档不牵连别的。
// 协同库自己也能在一条连接上放几份文档，但它按文档名分：同一页开两处会互相顶掉，拒绝一份就断整条，被拒的那份再也打不开。
//
// 帧 = 1 字节种类 + 4 字节通道编号 + 内容。message 的内容是协同库的原样数据，close 的是 2 字节关闭码 + 原因，open 没有。

// 和一份文档一条的连接同一个路径，靠参数区分：反向代理、CDN 只放行部署说明里写的那几条 WebSocket 路径，另开一条，
// 前面那层没跟着改的部署就连不上，而且只有一部分人连不上（按来源拦的规则），很难看出来
export const COLLAB_PATH = '/collab'
export const CHANNELS_PARAM = 'channels'
export const CHANNELS_URL = `${COLLAB_PATH}?${CHANNELS_PARAM}=1`

export type Frame =
  | { kind: 'open'; id: number }
  | { kind: 'message'; id: number; data: Uint8Array }
  | { kind: 'close'; id: number; code: number; reason: string }

const KINDS = ['open', 'message', 'close'] as const
const HEAD = 5

export function encodeFrame(frame: Frame): Uint8Array {
  const reason = frame.kind === 'close' ? new TextEncoder().encode(frame.reason) : null
  const size = frame.kind === 'message' ? frame.data.length : reason ? 2 + reason.length : 0
  const bytes = new Uint8Array(HEAD + size)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, KINDS.indexOf(frame.kind))
  view.setUint32(1, frame.id)
  if (frame.kind === 'message') bytes.set(frame.data, HEAD)
  if (frame.kind === 'close' && reason) {
    view.setUint16(HEAD, frame.code)
    bytes.set(reason, HEAD + 2)
  }
  return bytes
}

/** null = 不是这个格式 */
export function decodeFrame(bytes: Uint8Array): Frame | null {
  if (bytes.length < HEAD) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kind = KINDS[view.getUint8(0)]
  const id = view.getUint32(1)
  if (kind === 'open') return { kind, id }
  if (kind === 'message') return { kind, id, data: bytes.subarray(HEAD) }
  if (kind === 'close' && bytes.length >= HEAD + 2) {
    return { kind, id, code: view.getUint16(HEAD), reason: new TextDecoder().decode(bytes.subarray(HEAD + 2)) }
  }
  return null
}

/** 真正的那条 WebSocket 里用到的几样 */
export interface Wire {
  binaryType: string
  send(data: Uint8Array): void
  close(): void
  addEventListener(type: 'open' | 'message' | 'close', listener: (event: { data?: unknown; code?: number; reason?: string }) => void): void
}

export type ChannelEvents = {
  open: Record<string, never>
  message: { data: Uint8Array }
  close: { code: number; reason: string }
}
type Listener = (event: never) => void

const CONNECTING = 0
const OPEN = 1
const CLOSED = 3
/** 没有收到关闭码就断了（同浏览器 CloseEvent 的 1006） */
const LOST = 1006
/** 这么久一个字节都没收到，连接就当已经断了：开着的文档每 15 秒至少有一次来回 */
const SILENT_MS = 30_000

/** 一条通道，照浏览器 WebSocket 的样子给协同库用 */
export class Channel {
  binaryType = 'arraybuffer'
  readyState = CONNECTING
  readonly id: number
  private listeners = new Map<string, Set<Listener>>()

  constructor(private pool: ChannelPool) {
    this.id = pool.join(this)
  }

  addEventListener(type: string, listener: Listener): void {
    const set = this.listeners.get(type) ?? new Set()
    this.listeners.set(type, set.add(listener))
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener)
  }

  send(data: Uint8Array): void {
    this.pool.write({ kind: 'message', id: this.id, data })
  }

  close(): void {
    this.pool.leave(this)
  }

  emit<T extends keyof ChannelEvents>(type: T, event: ChannelEvents[T]): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) (listener as (event: ChannelEvents[T]) => void)(event)
  }
}

/** 所有通道共用的那条连接：有人要开通道才连，最后一条关掉就挂断。断了由各通道自己重连，先来的那条带着大家重新拨 */
export class ChannelPool {
  private wire: Wire | null = null
  private connected = false
  private heardAt = 0
  private nextId = 1
  private channels = new Map<number, Channel>()

  constructor(private dial: () => Wire) {}

  join(channel: Channel): number {
    const id = this.nextId++
    this.channels.set(id, channel)
    if (!this.wire) this.connect()
    // 和真的连接一样晚一步再报：调用的人这时还没挂上监听
    else if (this.connected) queueMicrotask(() => this.begin(channel))
    return id
  }

  leave(channel: Channel): void {
    if (!this.channels.delete(channel.id)) return
    const opened = channel.readyState === OPEN
    channel.readyState = CLOSED
    if (opened) this.write({ kind: 'close', id: channel.id, code: 1000, reason: '' })
    queueMicrotask(() => channel.emit('close', { code: 1000, reason: '' }))
    if (this.channels.size === 0 || (opened && Date.now() - this.heardAt > SILENT_MS)) this.reset()
  }

  write(frame: Frame): void {
    if (this.connected) this.wire?.send(encodeFrame(frame))
  }

  /** 整条断开，开着的通道都按掉线算 */
  reset(): void {
    const wire = this.wire
    this.drop(LOST, '')
    wire?.close()
  }

  private connect(): void {
    const wire = this.dial()
    wire.binaryType = 'arraybuffer'
    this.wire = wire
    wire.addEventListener('open', () => {
      if (wire !== this.wire) return
      this.connected = true
      this.heardAt = Date.now()
      for (const channel of [...this.channels.values()]) this.begin(channel)
    })
    wire.addEventListener('message', ({ data }) => {
      if (wire === this.wire) this.receive(new Uint8Array(data as ArrayBuffer))
    })
    wire.addEventListener('close', ({ code, reason }) => {
      if (wire === this.wire) this.drop(code ?? LOST, reason ?? '')
    })
  }

  private begin(channel: Channel): void {
    if (channel.readyState !== CONNECTING || !this.connected) return
    channel.readyState = OPEN
    this.write({ kind: 'open', id: channel.id })
    channel.emit('open', {})
  }

  private receive(bytes: Uint8Array): void {
    this.heardAt = Date.now()
    const frame = decodeFrame(bytes)
    if (!frame) throw new Error('协同连接收到认不得的数据')
    // 自己刚关掉的通道，对方在路上的消息还会到
    const channel = this.channels.get(frame.id)
    if (!channel) return
    if (frame.kind === 'message') channel.emit('message', { data: frame.data })
    if (frame.kind === 'close') {
      this.channels.delete(channel.id)
      channel.readyState = CLOSED
      channel.emit('close', { code: frame.code, reason: frame.reason })
      if (this.channels.size === 0) this.reset()
    }
  }

  private drop(code: number, reason: string): void {
    this.wire = null
    this.connected = false
    const gone = [...this.channels.values()]
    this.channels.clear()
    for (const channel of gone) channel.readyState = CLOSED
    for (const channel of gone) channel.emit('close', { code, reason })
  }
}
