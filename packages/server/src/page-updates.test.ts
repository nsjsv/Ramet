import { describe, expect, test } from 'vitest'
import { call, eventually, newCollection, patchRow, postPage, postRow, team, trashRows, type Team, type Who } from './collections/test-kit.js'

// 页面的更新流水：嵌着的合集与每一行的改动都在里面；空间主人看所有人的，别人只看自己的

type Entry = { id: string; page_id: string; collection_id: string | null; title: string; author_username: string | null; created_at: string; summary: Record<string, unknown>[] }

const updates = async (who: Who, pageId: string, query = ''): Promise<Entry[]> => (await call<Entry[]>('GET', `/api/pages/${pageId}/updates${query}`, who.cookie)).body

/** 宿主页 + 嵌在里面的看板 */
async function board(t: Team) {
  const host = await postPage(t.owner.cookie, { space_id: t.spaceId, title: '宿主' })
  const c = await newCollection(t, { parent_id: host, inline: true, title: '看板' })
  return { host, c }
}

describe('页面的更新流水带着嵌在里面的合集', () => {
  test('主人看得到每个人在卡片上做了什么；别人只看得到自己的', async () => {
    const t = await team()
    const { host, c } = await board(t)
    const status = c.status.id
    const row = (await postRow(t.member.cookie, c.id, { title: '写周报', set: { [status]: c.todo } })).body.id
    // 5 分钟之内接着改、换人改，每一次都要在
    await patchRow(t.member.cookie, c.id, row, { set: { [status]: c.doing } })
    await patchRow(t.owner.cookie, c.id, row, { set: { [status]: c.done } })
    await patchRow(t.member.cookie, c.id, row, { set: { [status]: c.todo } })
    const moved = (from: string, to: string) => [{ kind: 'prop', prop: status, from, to }]
    await eventually(async () => {
      const all = (await updates(t.owner, host)).filter((e) => e.page_id === row)
      expect(all.map((e) => [e.author_username, e.summary])).toEqual([
        [t.member.name, moved(c.done, c.todo)],
        [t.owner.name, moved(c.doing, c.done)],
        [t.member.name, moved(c.todo, c.doing)],
        [t.member.name, [{ kind: 'create', text: '' }]],
      ])
      expect(all[0]).toMatchObject({ collection_id: c.id, title: '写周报' })
    })
    // 差异照样是和前一版比，哪怕前一版是他看不到的别人改的
    const own = await updates(t.member, host)
    expect(own.map((e) => e.summary)).toEqual([moved(c.done, c.todo), moved(c.todo, c.doing), [{ kind: 'create', text: '' }]])
    expect(await updates(t.viewer, host)).toEqual([])
    // 合集页、行页看到的是同一份
    expect((await updates(t.owner, c.id)).filter((e) => e.page_id === row)).toHaveLength(4)
    expect(await updates(t.owner, row)).toHaveLength(4)
    expect((await updates(t.owner, row))[0]!.collection_id).toBe(c.id)
  })

  test('删掉的卡片记着是谁删的，恢复后这一条不再列', async () => {
    const t = await team()
    const { host, c } = await board(t)
    const row = (await postRow(t.member.cookie, c.id, { title: '不要了' })).body.id
    await trashRows(t.member.cookie, c.id, [row])
    const [latest] = await updates(t.owner, host)
    expect(latest).toMatchObject({ page_id: row, title: '不要了', author_username: t.member.name, summary: [{ kind: 'trash', text: '' }] })
    expect((await updates(t.member, host))[0]!.id).toBe(latest!.id)
    await call('POST', `/api/pages/${row}/restore`, t.owner.cookie)
    expect((await updates(t.owner, host)).some((e) => e.summary[0]?.kind === 'trash')).toBe(false)
  })

  test('按页续拉：几张卡片的改动合起来排，不重不漏', async () => {
    const t = await team()
    const { host, c } = await board(t)
    for (let i = 0; i < 5; i++) {
      const row = (await postRow(t.member.cookie, c.id, { title: `卡片${i}`, set: { [c.status.id]: c.todo } })).body.id
      await patchRow(t.member.cookie, c.id, row, { set: { [c.status.id]: c.doing } })
    }
    let all: Entry[] = []
    await eventually(async () => {
      all = await updates(t.owner, host)
      expect(all.filter((e) => e.title.startsWith('卡片'))).toHaveLength(10)
    })
    const paged: Entry[] = []
    for (;;) {
      const page = await updates(t.owner, host, `?limit=3${paged.length ? `&before=${encodeURIComponent(paged.at(-1)!.created_at)}` : ''}`)
      paged.push(...page)
      if (page.length < 3) break
    }
    expect(paged).toEqual(all)
  })
})
