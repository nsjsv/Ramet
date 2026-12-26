/* ---------- 侧栏要的几份列表存在本机，打开时先画 ----------
 * 页面、空间、目录树，键带用户 id。首个 GET 回来就换成服务端的；退出登录时删掉。
 * 写失败（隐私模式、配额满）只进控制台：它在首次同步的路上，抛出去整站就停在加载中。 */
import type { BoardsPayload, Space } from './api'

export const pagesCacheKey = (uid: string): string => `ramet_cache_pages_${uid}`
const spacesCacheKey = (uid: string): string => `ramet_cache_spaces_${uid}`
const boardsCacheKey = (uid: string): string => `ramet_cache_boards_${uid}`

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null')
  } catch {
    return null
  }
}

export function writeCache(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch (err) {
    console.error('list cache write failed:', err)
  }
}

export function readSpaces(uid: string): Space[] | null {
  const kept = read(spacesCacheKey(uid))
  return Array.isArray(kept) ? (kept as Space[]) : null
}
export const storeSpaces = (uid: string, spaces: Space[]): void => writeCache(spacesCacheKey(uid), JSON.stringify(spaces))

export const readBoards = (uid: string): BoardsPayload | null => read(boardsCacheKey(uid)) as BoardsPayload | null
export const storeBoards = (uid: string, boards: BoardsPayload): void => writeCache(boardsCacheKey(uid), JSON.stringify(boards))

export function forgetLists(uid: string): void {
  for (const key of [pagesCacheKey(uid), spacesCacheKey(uid), boardsCacheKey(uid)]) localStorage.removeItem(key)
}
