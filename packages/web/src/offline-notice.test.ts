import { afterEach, beforeEach, expect, test, vi } from 'vitest'

const { shown, sockets } = vi.hoisted(() => ({
  shown: [] as string[],
  sockets: [] as Array<{ status(s: string): void }>,
}))
vi.mock('./ui/toast', () => ({
  holdToast: (message: string) => {
    shown.push(message)
    return () => void shown.splice(shown.indexOf(message), 1)
  },
}))
vi.mock('./api', () => ({ api: { me: () => Promise.reject(new Error('offline')) } }))
vi.mock('./collab-doc', () => ({
  openCollabDoc: () => {
    const on = new Map<string, (e: unknown) => void>()
    sockets.push({ status: (status) => on.get('status')?.({ status }) })
    return { on: (type: string, cb: (e: unknown) => void) => on.set(type, cb), destroy: () => undefined }
  },
}))

import { subscribeControl } from './control'
import { installOfflineNotice } from './offline-notice'

installOfflineNotice()

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

test('断一小会儿不吭声，一直连不上才说，连上就收起', () => {
  const leave = subscribeControl(() => undefined)
  const wire = sockets.at(-1)!
  vi.advanceTimersByTime(3000)
  wire.status('connected')
  vi.advanceTimersByTime(60_000)
  expect(shown).toEqual([])

  // 一次次重拨失败，不该把等待一次次推后
  for (let i = 0; i < 4; i++) {
    wire.status('disconnected')
    vi.advanceTimersByTime(1000)
    wire.status('connecting')
    vi.advanceTimersByTime(1000)
  }
  expect(shown).toHaveLength(1)
  wire.status('connected')
  expect(shown).toEqual([])
  leave()
})

test('退出登录后没有连接要等，不算断线', () => {
  const leave = subscribeControl(() => undefined)
  vi.advanceTimersByTime(10_000)
  expect(shown).toHaveLength(1)
  leave()
  expect(shown).toEqual([])
  vi.advanceTimersByTime(60_000)
  expect(shown).toEqual([])
})
