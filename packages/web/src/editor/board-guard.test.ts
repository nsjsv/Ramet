import { expect, test } from 'vitest'
import { Schema, type Node as PMNode } from '@milkdown/kit/prose/model'
import { EditorState, NodeSelection } from '@milkdown/kit/prose/state'
import { eraseTowardBoard, lineBelowBoard } from './board-guard'
import { schema as base, posOf, stateAt } from './test-schema'

const schema = new Schema({
  nodes: base.spec.nodes.append({ collection_inline: { group: 'block', atom: true, attrs: { collectionId: { default: '' } } } }),
  marks: base.spec.marks,
})
const n = schema.nodes
const p = (text = ''): PMNode => n.paragraph!.create(null, text ? schema.text(text) : null)
const board = n.collection_inline!.create({ collectionId: 'c' })
const doc = (...blocks: PMNode[]): PMNode => n.doc!.create(null, blocks)

/** 删一下之后文档的样子（看板写作 ▦，光标写作 |）；null = 不归这里管 */
function erase(state: EditorState, dir: 1 | -1, held = false): string | null {
  let next = state
  if (!eraseTowardBoard(state, dir, held, (tr) => void (next = state.apply(tr)))) return null
  const { doc: d, selection } = next
  const out: string[] = []
  d.forEach((node, at) => {
    const text = node.textContent
    const caret = selection.from - at - 1
    out.push(node.isAtom ? '▦' : selection.empty && caret >= 0 && caret <= text.length ? `${text.slice(0, caret)}|${text.slice(caret)}` : text)
  })
  return out.join('/')
}
const caretIn = (d: PMNode, index: number, end = false): EditorState => {
  let at = 0
  for (let i = 0; i < index; i++) at += d.child(i).nodeSize
  return stateAt(d, at + 1 + (end ? d.child(index).content.size : 0))
}

test('有字的一行紧挨着看板：朝它删，什么都不动', () => {
  expect(erase(caretIn(doc(board, p('下')), 1), -1)).toBe('▦/|下')
  expect(erase(caretIn(doc(p('上'), board), 0, true), 1)).toBe('上|/▦')
})

test('空行：删掉这一行，光标去另一边；按住不放时停住', () => {
  expect(erase(caretIn(doc(p('上'), board, p(), p('下')), 2), -1)).toBe('上/▦/|下')
  expect(erase(caretIn(doc(p('上'), p(), board, p('下')), 1), 1)).toBe('上|/▦/下')
  expect(erase(caretIn(doc(p('上'), board, p()), 2), -1)).toBe('上|/▦')
  expect(erase(caretIn(doc(p('上'), board, p()), 2), -1, true)).toBe('上/▦/|')
})

test('删到只剩看板：再删它也不动，写字在它下面新起一行', () => {
  expect(erase(caretIn(doc(board, p()), 1), -1)).toBe('▦')
  const only = doc(board)
  const state = EditorState.create({ doc: only, selection: NodeSelection.create(only, 0) })
  expect(erase(state, -1)).toBe('▦')
  expect(erase(state, 1)).toBe('▦')
  const below = state.apply(lineBelowBoard(state)!)
  expect(below.doc.childCount).toBe(2)
  expect(below.selection.$from.parent).toBe(below.doc.child(1))
})

test('不挨着看板、行首还有样式可去：不归这里管', () => {
  const d = doc(p('上'), p('下'), board)
  expect(erase(caretIn(d, 1), -1)).toBeNull()
  expect(erase(stateAt(d, posOf(d, '下')), 1)).toBeNull()
  expect(erase(caretIn(doc(board, n.heading!.create({ level: 1 }, schema.text('题'))), 1), -1)).toBeNull()
})
