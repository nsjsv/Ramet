import { beforeEach, expect, test, vi } from 'vitest'
import * as Y from 'yjs'
import { newView, type CollectionRow } from '@ramet/shared/collection-model'
import type { RowsWindow } from '@ramet/shared/collection-query'
import type { KeptCollection } from './collection-disk'
import { createCollectionStore, type CollectionTransport } from './collection-store'

/* 不变量：本机存的那份只是打底——先到先画，服务端同步过就以服务端为准；没权限的当场删 */

const CID = 'c1'
const row = (id: string, title: string): CollectionRow => ({ id, title, icon: null, values: {}, position: 1, createdAt: '', createdBy: null, updatedAt: '', updatedBy: null }) as unknown as CollectionRow
const win = (title: string): RowsWindow => ({ rows: [row('r1', title)], total: 1, next: null }) as unknown as RowsWindow

function schemaDoc(viewName: string): Y.Doc {
  const doc = new Y.Doc()
  const root = doc.getMap<unknown>('collection')
  const views = new Y.Map<unknown>()
  const view = new Y.Map<unknown>()
  for (const [k, v] of Object.entries(newView(viewName, 'table', 0))) view.set(k, v)
  views.set('v1', view)
  root.set('views', views)
  return doc
}

let kept: KeptCollection | null
let dropped: string[]
let saved: number
let synced: () => void
let denied: () => void
let answer: (w: RowsWindow) => void

function open() {
  const transport = {
    connect: (_cid: string, doc = new Y.Doc()) => ({
      doc,
      provider: null,
      onSynced: (cb: () => void) => (synced = cb),
      onStateless: () => undefined,
      onDenied: (cb: () => void) => (denied = cb),
      destroy: () => undefined,
    }),
    rows: () => new Promise<RowsWindow>((r) => (answer = r)),
    disk: { load: async () => kept, save: () => void saved++, drop: (cid: string) => void dropped.push(cid) },
  } as unknown as CollectionTransport
  return createCollectionStore(transport).open(CID)
}

beforeEach(() => {
  vi.useFakeTimers()
  dropped = []
  saved = 0
  kept = {
    update: Y.encodeStateAsUpdate(schemaDoc('看板')),
    wins: [{ viewId: 'v1', scope: {}, state: { window: win('旧标题'), loading: false, loadingMore: false, error: null } }],
  }
})

const title = (h: ReturnType<typeof open>): string | undefined => h.windowState('v1').window?.rows[0]?.title

test('服务端还没应答就先画本机那份，取回来的盖掉它', async () => {
  const h = open()
  h.watchWindow('v1') // 组件比本机那份先到：取数已经在途
  await vi.advanceTimersByTimeAsync(0)
  expect(h.schema()?.views[0]?.name).toBe('看板')
  expect(title(h)).toBe('旧标题')
  answer(win('新标题'))
  await vi.advanceTimersByTimeAsync(0)
  expect(title(h)).toBe('新标题')
})

test('服务端先同步过，晚到的本机那份不再用', async () => {
  const h = open()
  synced()
  await vi.advanceTimersByTimeAsync(0)
  expect(title(h)).toBeUndefined()
})

test('服务端确认过的才往本机存；没权限就把存着的删掉', async () => {
  const h = open()
  await vi.advanceTimersByTimeAsync(5000)
  expect(saved).toBe(0)
  synced()
  await vi.advanceTimersByTimeAsync(5000)
  expect(saved).toBe(1)
  denied()
  expect(dropped).toEqual([CID])
  expect(h.status()).toBe('denied')
})
