// ---------- 每一页读到哪（device-memory.ts，刷新、关掉再开都在） ----------
// 记的是视口顶上那一块的 id 与它离滚动口顶边多远。一共留 LIMIT 页，最久没动的先丢。
// 滚动中每帧都会改，攒一下再写；写的时候并进当下存着的那份，别的标签页记的页不会被这边的旧内容盖掉。
import { keep, onMemoryOwner, recallList } from '../device-memory'

export type Place = { b: string; y: number }

const KEY = 'ramet.read-places'
const LIMIT = 300
const SAVE_MS = 300

/** 还没写下去的改动；null = 忘掉（回到了页顶） */
const pending = new Map<string, Place | null>()
let timer: ReturnType<typeof setTimeout> | undefined

onMemoryOwner(() => {
  clearTimeout(timer)
  timer = undefined
  pending.clear() // 是上一个人滚的，不能写到这个人名下
})

function stored(): [string, Place][] {
  return recallList(KEY).filter((e): e is [string, Place] => {
    if (!Array.isArray(e) || typeof e[0] !== 'string') return false
    const p = e[1] as Partial<Place> | null
    return typeof p?.b === 'string' && typeof p.y === 'number'
  })
}

export function placeOf(pageId: string): Place | null {
  const fresh = pending.get(pageId)
  return fresh !== undefined ? fresh : (stored().find(([id]) => id === pageId)?.[1] ?? null)
}

export function savePlaces(): void {
  clearTimeout(timer)
  timer = undefined
  if (pending.size === 0) return
  const kept = stored().filter(([id]) => !pending.has(id))
  for (const [id, place] of pending) if (place) kept.push([id, place])
  pending.clear()
  keep(KEY, JSON.stringify(kept.slice(-LIMIT)))
}

export function setPlace(pageId: string, place: Place | null): void {
  pending.set(pageId, place)
  timer ??= setTimeout(savePlaces, SAVE_MS)
}

// 滚完马上关掉标签页：等不到定时器
if (typeof window !== 'undefined') window.addEventListener('pagehide', savePlaces)
