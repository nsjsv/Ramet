// 在列表条目里粘贴列表：条目空着就由粘进来的顶替；写了字、光标在末尾就接在它后面。都和原来那条同级，
// 直接插在光标处会变成它的子列表。

import type { Fragment } from '@milkdown/kit/prose/model'
import { Selection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { isListNode } from './list-ops'

/** content 全是列表、光标在条目自己那段字的末尾才接手，否则返回 null */
export function pasteListsAt(state: EditorState, content: Fragment): Transaction | null {
  const { empty, $from } = state.selection
  if (!empty || $from.depth < 3 || $from.node(-1).type.name !== 'list_item') return null
  if ($from.index(-1) !== 0 || $from.parentOffset !== $from.parent.content.size) return null
  if (content.childCount === 0 || !content.content.every(isListNode)) return null
  // 独占一个列表的条目：列表整个并排放，记号跟着粘进来的走；有兄弟的放进同一个列表
  const alone = $from.node(-2).childCount === 1
  const depth = alone ? -2 : -1
  const nodes = alone ? content.content : content.content.flatMap((list) => list.content.content)
  const blank = $from.node(-1).childCount === 1 && $from.parent.content.size === 0
  const at = blank ? $from.before(depth) : $from.after(depth)
  const tr = state.tr.replaceWith(at, $from.after(depth), nodes)
  const end = at + nodes.reduce((size, node) => size + node.nodeSize, 0)
  return tr.setSelection(Selection.near(tr.doc.resolve(end), -1))
}
