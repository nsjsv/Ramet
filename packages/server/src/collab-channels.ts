// ---------- 一条协同连接里的多条通道（服务端这头） ----------
// 帧的格式和为什么要分通道见 @ramet/shared/collab-channels。这里把每条通道装成一条单独的 ws 交给协同库，
// 库里按连接做的事（准不准连、只读、收回权限时断开、心跳）都落在通道上，不用另写一套。
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { decodeFrame, encodeFrame } from '@ramet/shared/collab-channels'

const OPEN = 1
const CLOSED = 3

/** 照 ws 的 WebSocket 给，只有协同库用到的那几样 */
class Channel extends EventEmitter {
  binaryType = 'nodebuffer'
  readyState = OPEN
  private ending = false

  constructor(
    private id: number,
    private wire: WebSocket,
    private forget: () => void,
  ) {
    super()
  }

  send(data: Uint8Array, done?: (err?: Error) => void): void {
    this.wire.send(encodeFrame({ kind: 'message', id: this.id, data }), done)
  }

  ping(): void {
    this.wire.ping()
  }

  close(code = 1000, reason = ''): void {
    if (this.ending) return
    this.wire.send(encodeFrame({ kind: 'close', id: this.id, code, reason }), () => undefined)
    this.end(code, reason)
  }

  /** 晚一拍才算关：刚收到的改动在库里要转几道微任务才落进文档，当场关会丢掉最后一笔 */
  end(code: number, reason: string): void {
    if (this.ending) return
    this.ending = true
    this.forget()
    setImmediate(() => {
      this.readyState = CLOSED
      this.emit('close', code, Buffer.from(reason))
    })
  }
}

/** 接住一条分通道的连接；对方每开一条通道，就把它当一条新连接交给 accept */
export function serveChannels(wire: WebSocket, accept: (socket: WebSocket) => void): void {
  const channels = new Map<number, Channel>()
  wire.on('message', (raw: Buffer) => {
    const frame = decodeFrame(raw)
    const channel = frame && channels.get(frame.id)
    if (!frame || (frame.kind === 'open' && channel)) {
      wire.close(1002, 'bad frame')
      return
    }
    if (frame.kind === 'open') {
      const opened = new Channel(frame.id, wire, () => channels.delete(frame.id))
      channels.set(frame.id, opened)
      accept(opened as unknown as WebSocket)
      return
    }
    // 这头刚关掉的通道，对方在路上的消息还会到，不理
    if (frame.kind === 'message') channel?.emit('message', frame.data, true)
    else channel?.end(frame.code, frame.reason)
  })
  wire.on('pong', () => {
    for (const channel of channels.values()) channel.emit('pong')
  })
  wire.on('close', (code: number, reason: Buffer) => {
    for (const channel of [...channels.values()]) channel.end(code, reason.toString())
  })
}
