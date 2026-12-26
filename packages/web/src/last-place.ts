/* ---------- 上次看到哪：上次停的地址、上次的空间、每个空间上次打开的页 ----------
 * 记在这台浏览器上，键带用户 id：同一台浏览器换个人登录，不能落到上一个人停的地方。
 * 打开网站先回上次停的地址（文档不一定在侧栏选着的那个空间里，所以不能只按空间记）；那一页没了，以及切空间时，
 * 由 landingPage 决定落到哪一页：这个空间记着的那页还在就回去，否则是侧栏里从上往下的第一页。 */
import { pagesInPageTree } from '@ramet/shared/page-tree'
import type { Page } from './api'
import { pagesOfArea, type PageArea } from './page-area'

const spaceKey = (uid: string): string => `ramet_last_space_${uid}`
const routeKey = (uid: string): string => `ramet_last_route_${uid}`
const pagesKey = (uid: string): string => `ramet_last_page_map_${uid}`

/** 侧栏从上到下的几栏（Boards.tsx） */
const SIDEBAR_AREAS: readonly PageArea[] = ['public', 'shared', 'private']

function save(key: string, value: string): void {
  try {
    localStorage.setItem(key, value)
  } catch (err) {
    console.error('save last place failed:', err) // 隐私模式 / 配额满：丢的只是记忆，不能中断页面
  }
}

export function lastSpaceId(uid: string): string | null {
  return localStorage.getItem(spaceKey(uid))
}

export function rememberSpace(uid: string, spaceId: string): void {
  save(spaceKey(uid), spaceId)
}

/** 上次停在哪个地址：文档、Genet、收件箱、空间 AI */
export function lastRoute(uid: string): string | null {
  return localStorage.getItem(routeKey(uid))
}

const STAY = /^\/(page|ai|inbox|spaces)(\/|$)/

/** 首页、接受邀请这些只是路过，不算停过 */
export function rememberRoute(uid: string, path: string): void {
  if (STAY.test(path)) save(routeKey(uid), path)
}

/** 空间 id → 上次打开的页 id。失效的页（删了、换了空间）留着无害，landingPage 按当前列表核对 */
function lastPages(uid: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(pagesKey(uid)) ?? '{}')
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, string>) : {}
  } catch {
    return {} // 存的内容坏了：当没有记忆
  }
}

export function rememberPage(uid: string, spaceId: string, pageId: string): void {
  const map = lastPages(uid)
  if (map[spaceId] !== pageId) save(pagesKey(uid), JSON.stringify({ ...map, [spaceId]: pageId }))
}

type Placed = Pick<Page, 'id' | 'parent_id' | 'space_id' | 'in_page_tree' | 'private_owner'>

/** 侧栏里从上往下的第一页。页面列表按「同一个父页里的先后」排，不同父页的混在一起：合集的行都有序号，
 *  没拖动过的顶层页没有，直接取列表的第一个会落到某一行上，所以只在每一栏的顶层页里取 */
function firstPage<P extends Placed>(inSpace: P[], uid: string): P | null {
  const tree = pagesInPageTree(inSpace)
  for (const area of SIDEBAR_AREAS) {
    const column = pagesOfArea(tree, area, uid)
    const ids = new Set(column.map((p) => p.id))
    const top = column.find((p) => !p.parent_id || !ids.has(p.parent_id))
    if (top) return top
  }
  // 页面树是空的，只有目录树文档：它们不在页面树里，但仍然是这个空间的页
  return inSpace[0] ?? null
}

/** 进这个空间时打开哪一页；空间里没有页 = null */
export function landingPage<P extends Placed>(pages: readonly P[], spaceId: string, uid: string): P | null {
  const inSpace = pages.filter((p) => p.space_id === spaceId)
  const last = lastPages(uid)[spaceId]
  return inSpace.find((p) => p.id === last) ?? firstPage(inSpace, uid)
}
