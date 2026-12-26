import { expect, test } from 'vitest'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { leaveLastBlock } from './edge-arrows'
import { code, doc, p, posOf, quote, run, schema, stateAt, userMsg } from './test-schema'

const n = schema.nodes
const cell = (text: string): PMNode => n.table_cell!.create(null, p(text))
const table = n.table!.create(null, [n.table_header_row!.create(null, [n.table_header!.create(null, p('头')), n.table_header!.create(null, p('头二'))]), n.table_row!.create(null, [cell('左'), cell('右')])])

const press = (d: PMNode, pos: number, lastLine = true) => run(stateAt(d, pos), (s, dispatch) => leaveLastBlock(s, dispatch, { endOfTextblock: () => lastLine }))

test('最后一块是代码块、表格（最后一行哪一格都行）：↓ 在下面新起一段', () => {
  for (const [d, mark] of [[doc(p('上'), code('甲')), '甲'], [doc(table), '左'], [doc(table), '右'], [doc(quote(p('引'))), '引']] as const) {
    const out = press(d, posOf(d, mark))!
    expect(out.doc.childCount).toBe(d.childCount + 1)
    expect(out.state.selection.$from.parent).toBe(out.doc.lastChild)
  }
})

test('还没到最后一行、后面还有块、普通段落、消息草稿：照旧', () => {
  const d = doc(code('甲'), p('下'))
  expect(press(d, 1)).toBeNull()
  expect(press(d, posOf(d, '下'))).toBeNull()
  expect(press(doc(code('甲')), 1, false)).toBeNull()
  expect(press(doc(table), posOf(doc(table), '头'))).toBeNull()
  expect(press(doc(userMsg(p('问'))), 2)).toBeNull()
})
