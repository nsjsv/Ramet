/* ---------- 本机的 IndexedDB 库 ----------
 * 正文（editor-session.ts）和合集（collection/collection-disk.ts）的内容在本机各存一份，打开时先画它。
 * 库名带登录的人：换人登录看不到上一个人的。主动退出就删掉这个人的；会话过期不删，里面可能有断网时写了还没传上去的字。 */
import { IndexeddbPersistence } from 'y-indexeddb'
import * as Y from 'yjs'
import { memoryOwner } from './device-memory'

const ownedBy = (uid: string): string => `ramet/${uid}/`

export const localDbName = (what: string): string => ownedBy(memoryOwner()) + what
export const pageDbName = (pageId: string): string => localDbName(`page/${pageId}`)

/** 所有库的名字；老浏览器没有这个接口就当没有 */
async function dbNames(): Promise<string[]> {
  const list = (await indexedDB.databases?.()) ?? []
  return list.flatMap((d) => (d.name ? [d.name] : []))
}

/** 删掉这个人的库。还开着的，等它关上浏览器自己删 */
export async function forgetLocalDbs(uid: string): Promise<void> {
  for (const name of await dbNames()) if (name.startsWith(ownedBy(uid))) indexedDB.deleteDatabase(name)
}

const UNOWNED_PAGE = /^ramet-page-(.+)$/

/** 以前正文的库名不带人：并进第一个登录的人名下（同 device-memory.ts），再删掉旧的。一个一个来，不跟界面抢 */
export async function claimUnownedPages(): Promise<void> {
  for (const name of await dbNames()) {
    const pageId = name.match(UNOWNED_PAGE)?.[1]
    if (!pageId) continue
    const doc = new Y.Doc()
    const old = new IndexeddbPersistence(name, doc)
    await old.whenSynced
    const mine = new IndexeddbPersistence(pageDbName(pageId), doc) // 建好时把 doc 里已有的整份写进去
    await mine.whenSynced
    await mine.destroy()
    await old.clearData()
    doc.destroy()
  }
}
