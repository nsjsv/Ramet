import { beforeEach, describe, expect, it, vi } from 'vitest'
import { keep, recall, setMemoryOwner } from './device-memory'
import { placeOf, savePlaces, setPlace } from './editor/kept-places'
import { drawerWasOpen, rememberDrawer } from './page-drawer'
import { keepUnsent, unsent } from './unsent'

let kept: Map<string, string>

beforeEach(() => {
  kept = new Map()
  vi.stubGlobal('localStorage', {
    get length() {
      return kept.size
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
    removeItem: (k: string) => void kept.delete(k),
  })
  setMemoryOwner(null)
})

describe('同一台浏览器上换人登录', () => {
  it('各看各的，换回来还是自己走的时候的样子', () => {
    setMemoryOwner('a')
    keep('ramet.collection.view.c1', 'board')
    keepUnsent('chat:p1', '写了一半')
    setMemoryOwner('b')
    expect(recall('ramet.collection.view.c1')).toBeNull()
    expect(unsent('chat:p1')).toBe('')
    keep('ramet.collection.view.c1', 'table')
    setMemoryOwner('a')
    expect(recall('ramet.collection.view.c1')).toBe('board')
    expect(unsent('chat:p1')).toBe('写了一半')
  })

  it('不带用户 id 的旧记忆归第一个登录的人，后面的人看不到', () => {
    kept.set('ramet:viewmode:p1', 'chat')
    kept.set('ramet.tree.pages.s1', '["x"]')
    kept.set('ramet:theme', 'dark')
    setMemoryOwner('a')
    expect(recall('ramet:viewmode:p1')).toBe('chat')
    expect(recall('ramet.tree.pages.s1')).toBe('["x"]')
    setMemoryOwner('b')
    expect(recall('ramet:viewmode:p1')).toBeNull()
    expect(kept.get('ramet:theme')).toBe('dark') // 登录前就要用的不归人
  })

  it('上一个人刚滚完就退出，位置不会记到下一个人名下', () => {
    setMemoryOwner('a')
    setPlace('p1', { b: 'b1', y: 0 })
    setMemoryOwner('b')
    savePlaces()
    expect(placeOf('p1')).toBeNull()
  })
})

describe('读到哪', () => {
  beforeEach(() => setMemoryOwner('a'))

  it('还没写下去就能读到，写下去以后也在；回到页顶就忘掉', () => {
    setPlace('p1', { b: 'b1', y: -12 })
    expect(placeOf('p1')).toEqual({ b: 'b1', y: -12 })
    savePlaces()
    expect(placeOf('p1')).toEqual({ b: 'b1', y: -12 })
    setPlace('p1', null)
    savePlaces()
    expect(placeOf('p1')).toBeNull()
  })

  it('写的时候不盖掉别的标签页刚记的页', () => {
    setPlace('p1', { b: 'b1', y: 0 })
    keep('ramet.read-places', JSON.stringify([['p2', { b: 'b2', y: 3 }]]))
    savePlaces()
    expect(placeOf('p1')).toEqual({ b: 'b1', y: 0 })
    expect(placeOf('p2')).toEqual({ b: 'b2', y: 3 })
  })

  it('只留最近的 300 页', () => {
    for (let i = 0; i <= 300; i++) setPlace(`p${i}`, { b: 'b', y: i })
    savePlaces()
    expect(placeOf('p0')).toBeNull()
    expect(placeOf('p300')).toEqual({ b: 'b', y: 300 })
  })
})

describe('右侧抽屉', () => {
  it('从历史换到评论，记的是评论；关掉就都不开', () => {
    setMemoryOwner('a')
    rememberDrawer('p1', 'history', true)
    rememberDrawer('p1', 'comments', true)
    rememberDrawer('p1', 'history', false)
    expect(drawerWasOpen('p1', 'comments')).toBe(true)
    rememberDrawer('p1', 'comments', false)
    expect(drawerWasOpen('p1', 'comments')).toBe(false)
    expect(drawerWasOpen('p1', 'history')).toBe(false)
  })
})
