import { beforeEach, describe, expect, it, vi } from 'vitest'
import { landingPage, lastRoute, lastSpaceId, rememberPage, rememberRoute, rememberSpace } from './last-place'
import { recentPageIds, recordRecentPage } from './recent-pages'

const page = (id: string, parent: string | null = null, more: { private_owner?: string | null; in_page_tree?: boolean; space_id?: string } = {}) => ({
  id,
  parent_id: parent,
  space_id: 's1',
  private_owner: null,
  in_page_tree: true,
  ...more,
})

beforeEach(() => {
  const kept = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => void kept.set(k, v),
  })
})

describe('进空间时打开哪一页', () => {
  // 服务端按 position 排、没有的在后：合集的行都有序号，没拖动过的顶层页没有，所以行排在它所在的合集前面
  const board = [page('row-1', 'board'), page('row-2', 'board'), page('home'), page('board')]

  it('没有记忆时是侧栏的第一页，不是列表里排在最前的合集行', () => {
    expect(landingPage(board, 's1', 'me')?.id).toBe('home')
  })

  it('停在看板上离开，再进来还是看板', () => {
    rememberPage('me', 's1', 'row-1')
    rememberPage('me', 's1', 'board')
    expect(landingPage(board, 's1', 'me')?.id).toBe('board')
  })

  it('同一台浏览器上的另一个人不受上一个人的影响', () => {
    rememberSpace('me', 's1')
    rememberPage('me', 's1', 'board')
    recordRecentPage('me', 'board')
    expect(lastSpaceId('new')).toBeNull()
    expect(landingPage(board, 's1', 'new')?.id).toBe('home')
    expect(recentPageIds('new')).toEqual([])
  })

  it('记着的页没了、挪去了别的空间，就回到第一页', () => {
    rememberPage('me', 's1', 'gone')
    expect(landingPage(board, 's1', 'me')?.id).toBe('home')
    rememberPage('me', 's1', 'moved')
    expect(landingPage([...board, page('moved', null, { space_id: 's2' })], 's1', 'me')?.id).toBe('home')
  })

  it('按侧栏从上到下：公共、分享给我的、私人；都没有才是目录树文档', () => {
    const mine = page('mine', null, { private_owner: 'me' })
    const shared = page('shared', 'hidden-parent', { private_owner: 'bob' })
    const doc = page('doc', null, { in_page_tree: false })
    expect(landingPage([doc, mine, shared, page('open')], 's1', 'me')?.id).toBe('open')
    expect(landingPage([doc, mine, shared], 's1', 'me')?.id).toBe('shared')
    expect(landingPage([doc, mine], 's1', 'me')?.id).toBe('mine')
    expect(landingPage([doc], 's1', 'me')?.id).toBe('doc')
    expect(landingPage([], 's1', 'me')).toBeNull()
  })

  it('停在收件箱离开，回来还在收件箱；路过首页、接受邀请不算停', () => {
    rememberRoute('me', '/inbox')
    rememberRoute('me', '/')
    rememberRoute('me', '/join/abc')
    expect(lastRoute('me')).toBe('/inbox')
    expect(lastRoute('new')).toBeNull()
  })
})
