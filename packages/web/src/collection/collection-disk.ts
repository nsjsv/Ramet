// ---------- 合集在本机存一份（IndexedDB），刷新 / 重开网站时先画它 ----------
// 内存里的冷缓存（collection-cache.ts）刷新就没了；这里存的是同样的东西：集合文档 + 看过的各窗口最后一份。
// 打开时连接照常建，本机这份先到就先画、窗口记着要重取，服务端同步过就以它为准。
// 一个集合一条记录，至多 MAX 个，最久没写的先丢；没权限了（denied）当场删。库按人分，退出登录删掉（local-dbs.ts）。
import * as Y from 'yjs'
import { localDbName } from '../local-dbs'
import type { ColdWin } from './collection-windows'

export type KeptCollection = { update: Uint8Array; wins: ColdWin[] }

export type CollectionDisk = {
  load: (cid: string) => Promise<KeptCollection | null>
  save: (cid: string, doc: Y.Doc, wins: ColdWin[]) => void
  drop: (cid: string) => void
}

const STORE = 'collections'
const MAX = 40

type Kept = KeptCollection & { cid: string; at: number }

function done<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

let open: { name: string; db: Promise<IDBDatabase> } | null = null

function database(): Promise<IDBDatabase> {
  const name = localDbName('collections')
  if (open?.name === name) return open.db
  void open?.db.then((db) => db.close()) // 换了人：放开上一个人的库
  const req = indexedDB.open(name, 1)
  req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'cid' }).createIndex('at', 'at')
  const db = done(req).then((opened) => {
    // 退出登录要删这个库：不关上，删除就一直排着
    opened.onversionchange = () => {
      opened.close()
      if (open?.db === db) open = null
    }
    return opened
  })
  open = { name, db }
  return db
}

const store = async (mode: IDBTransactionMode): Promise<IDBObjectStore> => (await database()).transaction(STORE, mode).objectStore(STORE)

async function write(kept: Kept): Promise<void> {
  const s = await store('readwrite')
  await done(s.put(kept))
  const extra = (await done(s.count())) - MAX
  if (extra <= 0) return
  for (const cid of await done(s.index('at').getAllKeys(null, extra))) s.delete(cid)
}

/** 读写不了（隐私模式、配额满）只是打开慢一点 */
const report = (err: unknown): void => console.error('collection disk:', err)

export const collectionDisk: CollectionDisk = {
  load: async (cid) => {
    try {
      return ((await done((await store('readonly')).get(cid))) as Kept | undefined) ?? null
    } catch (err) {
      report(err)
      return null
    }
  },
  save: (cid, doc, wins) => void write({ cid, at: Date.now(), update: Y.encodeStateAsUpdate(doc), wins }).catch(report),
  drop: (cid) => void store('readwrite').then((s) => done(s.delete(cid))).catch(report),
}
