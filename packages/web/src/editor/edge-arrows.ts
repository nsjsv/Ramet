// 上下键走到头：正文第一行按 ↑ 到标题末尾；最后一块是代码块、表格这类光标出不去的，在它最后一行按 ↓ 下面新起一段。

import { Plugin, Selection, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { blockSelectKey } from './block-select-key'

/** 光标在这些块里时只能点下面的空白才出得去。消息块不算：在草稿里多按一下 ↓ 不该在它后面多出一段 */
const CLOSED = new Set(['code_block', 'table', 'callout', 'toggle', 'blockquote', 'columns'])

/** 光标所在的块在每一层都是第一个（dir = -1）/ 最后一个（1）；表格的一行、分栏里各格并排，不分先后 */
function atEdge(state: EditorState, dir: 1 | -1): boolean {
  const { empty, $from } = state.selection
  if (!empty || !$from.parent.isTextblock || blockSelectKey.getState(state)?.active) return false // 选中整块时上下键是换块
  for (let d = 0; d < $from.depth; d++) {
    const node = $from.node(d)
    if (node.type.spec.tableRole === 'row' || node.type.name === 'columns') continue
    if ($from.index(d) !== (dir === 1 ? node.childCount - 1 : 0)) return false
  }
  return true
}

export function leaveLastBlock(state: EditorState, dispatch?: (tr: Transaction) => void, view?: Pick<EditorView, 'endOfTextblock'>): boolean {
  if (!atEdge(state, 1) || !CLOSED.has(state.selection.$from.node(1).type.name) || !view?.endOfTextblock('down')) return false
  if (dispatch) {
    const end = state.doc.content.size
    const tr = state.tr.insert(end, state.schema.nodes.paragraph!.create())
    dispatch(tr.setSelection(TextSelection.create(tr.doc, end + 1)).scrollIntoView())
  }
  return true
}

function goToTitle(title: EditorView): void {
  title.focus()
  title.dispatch(title.state.tr.setSelection(Selection.atEnd(title.state.doc)).scrollIntoView())
}

/** 页面编辑器才挂（有标题可去）。必须排在 gfm 之前：表格的按键处理走到头时会把光标挪到最后一格，轮不到这里 */
export const edgeArrows = (getTitle: () => EditorView | null) =>
  $prose(
    () =>
      new Plugin({
        props: {
          handleKeyDown: (view, event) => {
            if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || view.composing || !view.editable) return false
            if (event.key === 'ArrowDown') return leaveLastBlock(view.state, view.dispatch, view)
            const title = getTitle()
            if (event.key !== 'ArrowUp' || !title || !atEdge(view.state, -1) || !view.endOfTextblock('up')) return false
            goToTitle(title)
            return true
          },
        },
      }),
  )
