import { expect, test } from 'vitest'
import { Fragment } from '@milkdown/kit/prose/model'
import { pasteListsAt } from './paste-list'
import { doc, li, ol, p, posOf, shape, stateAt, ul } from './test-schema'

const two = Fragment.from([ul(li('', p('二'))), ul(li('', p('三')))])

test('空条目里粘贴列表：顶替空条目，不套一层', () => {
  const d = doc(ul(li('a', p('一'))), ul(li('b', p())))
  const tr = pasteListsAt(stateAt(d, d.content.size - 3), two)!
  expect(shape(tr.doc)).toEqual(shape(doc(ul(li('a', p('一'))), ul(li('', p('二'))), ul(li('', p('三'))))))
  expect(tr.selection.$from.parent.textContent).toBe('三')
})

test('写了字、光标在末尾：接在后面，和原来那条同级；光标在中间不接手', () => {
  const d = doc(ul(li('a', p('一一'))), p('尾'))
  const at = posOf(d, '一一')
  expect(shape(pasteListsAt(stateAt(d, at + 2), two)!.doc)).toEqual(shape(doc(ul(li('a', p('一一'))), ul(li('', p('二'))), ul(li('', p('三'))), p('尾'))))
  expect(pasteListsAt(stateAt(d, at + 1), two)).toBeNull()
})

test('嵌套列表里有兄弟：放进同一个列表', () => {
  const d = doc(ul(li('a', p('一'), ol(li('b', p('甲')), li('c', p('乙'))))))
  const tr = pasteListsAt(stateAt(d, posOf(d, '甲') + 1), two)!
  expect(shape(tr.doc)).toEqual(shape(doc(ul(li('a', p('一'), ol(li('b', p('甲')), li('', p('二')), li('', p('三')), li('c', p('乙'))))))))
})

test('不全是列表、不在条目里：不接手', () => {
  const d = doc(ul(li('a', p('一'))), p('段'))
  expect(pasteListsAt(stateAt(d, posOf(d, '一') + 1), Fragment.from([ul(li('', p('二'))), p('三')]))).toBeNull()
  expect(pasteListsAt(stateAt(d, posOf(d, '段') + 1), two)).toBeNull()
})
