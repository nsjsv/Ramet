/* ---------- 打开一份协同文档 ----------
 * 整个网页只连一条 WebSocket，每份文档在里面占一条通道（为什么见 @ramet/shared/collab-channels）。
 * 要连协同文档的地方都从这里开，自己 new 一个 provider 会多出一条要排队握手的连接。 */

import { HocuspocusProvider, HocuspocusProviderWebsocket } from '@hocuspocus/provider'
import type * as Y from 'yjs'
import { Channel, ChannelPool, CHANNELS_PATH, type Wire } from '@ramet/shared/collab-channels'
import { PAGE_OWNER_PARAM } from '@ramet/shared/page-owner'
import { onMemoryOwner, signedInAs } from './device-memory'

/** dev 走 vite 代理，线上同源直连：一律按 location.host 推导 */
const pool = new ChannelPool(() => {
  const url = new URL(CHANNELS_PATH, location.href)
  url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
  const uid = signedInAs()
  if (uid) url.searchParams.set(PAGE_OWNER_PARAM, uid)
  return new WebSocket(url) as Wire
})

// 连接认的是建立那一刻登录的人：换了人，整条重建
onMemoryOwner(() => pool.reset())

class PooledSocket extends Channel {
  constructor() {
    super(pool)
  }
}

/** document：接着用已有的文档，同步只走差量；缺省新建一份 */
export function openCollabDoc(name: string, document?: Y.Doc): HocuspocusProvider {
  const socket = new HocuspocusProviderWebsocket({ url: CHANNELS_PATH, WebSocketPolyfill: PooledSocket as unknown as typeof WebSocket })
  const provider = new HocuspocusProvider({ websocketProvider: socket, name, ...(document ? { document } : {}) })
  // provider.destroy() 只告诉服务端不看这份文档了，不管底下的连接，留着它会自己再连一条空的。
  // 开着的通道等服务端收完在途的改动、回头关掉它再拆；还没连上的当场拆
  provider.on('destroy', () => {
    socket.shouldConnect = false
    if (socket.webSocket?.readyState === WebSocket.OPEN) socket.on('close', () => socket.destroy())
    else queueMicrotask(() => socket.destroy())
  })
  return provider
}
