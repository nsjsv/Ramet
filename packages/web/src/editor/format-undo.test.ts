import { expect, test } from 'vitest'
import { customInputRulesKey } from '@milkdown/kit/prose'
import { EditorState, TextSelection, type Transaction } from '@milkdown/kit/prose/state'
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import { formatUndoPlugin, undoFormat } from './format-undo'
import { doc, li, p, posOf, run, schema, shape, ul } from './test-schema'

const at = (d: PMNode, pos: number): EditorState => EditorState.create({ doc: d, selection: TextSelection.create(d, pos), plugins: [formatUndoPlugin()] })
/** 输入规则在 from..to 上打 text 触发的那一笔 */
const byRule = (tr: Transaction, from: number, to: number, text: string): Transaction => tr.setMeta(customInputRulesKey, { transform: tr, from, to, text })

/** 「上 / - 打完空格 / 下」：第二段刚变成列表，随后补了块 id */
function turnedIntoList(): EditorState {
  const d = doc(p('上', 'a'), p('-', 'b'), p('下', 'c'))
  const caret = posOf(d, '-') + 1
  const start = at(d, caret)
  const list = start.apply(byRule(start.tr.replaceWith(caret - 2, caret + 1, ul(li('', p('', 'b')))), caret, caret, ' '))
  return list.apply(list.tr.setNodeAttribute(caret - 1, 'id', 'x').setMeta('appendedTransaction', list.tr))
}

test('变成列表后马上撤销：变回打的那几个字，光标在后面，别的块不动', () => {
  const back = run(turnedIntoList(), undoFormat)!
  expect(shape(back.doc)).toBe(shape(doc(p('上', 'a'), p('- ', 'b'), p('下', 'c'))))
  expect(back.state.selection.$from.parentOffset).toBe(2)
  expect(run(back.state, undoFormat)).toBeNull() // 只管一次，再按归撤销栈
})

test('又打了字、挪了光标：不再接手', () => {
  const s = turnedIntoList()
  expect(run(s.apply(s.tr.insertText('字')), undoFormat)).toBeNull()
  expect(run(s.apply(s.tr.setSelection(TextSelection.atStart(s.doc))), undoFormat)).toBeNull()
})

test('加粗：变回带星号的字；回车触发的不多出换行', () => {
  const d = doc(p('看**重点*', 'a'))
  const end = d.content.size - 1
  const s = at(d, end)
  const bold = s.apply(byRule(s.tr.replaceWith(2, end, schema.text('重点', [schema.marks.strong!.create()])), end, end, '*'))
  expect(run(bold, undoFormat)!.doc.textContent).toBe('看**重点**')
  const fence = at(doc(p('```', 'a')), 4)
  const code = fence.apply(byRule(fence.tr.replaceWith(0, 5, schema.nodes.code_block!.create()), 4, 4, '\n'))
  expect(shape(run(code, undoFormat)!.doc)).toBe(shape(doc(p('```', 'a'))))
})
