// ---------- 看板（合集块）只有明确删它才删 ----------
// 它连着一整个合集，在正文里却只是一个光标进不去的块，默认按键会顺手带走它：上一行末尾按 Delete、下面的空行里退格、
// 删掉旁边最后一段字之后（没有能放光标的地方，编辑器就选中它）再按一下退格或者打一个字。
// 明确的删法照旧：选中整块再删、手柄菜单的「删除」、拖选跨过它一起删。
// 排在 blockSelectKeys 之后（选中整块时的按键归它）、editingKeys 之前。

import { NodeSelection, Plugin, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import type { EditorView } from '@milkdown/kit/prose/view'
import { $prose } from '@milkdown/kit/utils'
import { stripBlockStyle } from './block-backspace'
import { blockSelectKey } from './block-select-key'
import { isCollectionBlock } from './collection-block'

/** 没有能放光标的地方时，编辑器停在看板上 */
function onBoard(state: EditorState): state is EditorState & { selection: NodeSelection } {
  return state.selection instanceof NodeSelection && isCollectionBlock(state.selection.node.type.name) && !blockSelectKey.getState(state)?.active
}

/** 停在看板上时要写字：在它下面新起一行 */
export function lineBelowBoard(state: EditorState): Transaction | null {
  if (!onBoard(state)) return null
  const { to } = state.selection
  const tr = state.tr.insert(to, state.schema.nodes.paragraph!.create())
  return tr.setSelection(TextSelection.create(tr.doc, to + 1)).scrollIntoView()
}

/** 光标朝 dir 那边再删就碰到看板了。隔着列表、引用这些外壳也算 */
function facesBoard(state: EditorState, dir: 1 | -1): boolean {
  const { $from, empty } = state.selection
  if (!empty || !$from.parent.isTextblock || $from.parentOffset !== (dir === 1 ? $from.parent.content.size : 0)) return false
  for (let d = $from.depth - 1; d >= 0; d--) {
    const node = $from.node(d)
    const beside = node.maybeChild($from.index(d) + dir)
    if (beside) return isCollectionBlock(beside.type.name)
    if (node.type.spec.isolating) return false
  }
  return false
}

/** 朝着看板删（dir：退格 -1，Delete 1）：看板不动。这一行是空的就删掉这一行，光标去它另一边；
 *  按住不放时停在空行（held），不然删完这一行会跳到看板那头接着删 */
export function eraseTowardBoard(state: EditorState, dir: 1 | -1, held: boolean, dispatch?: (tr: Transaction) => void): boolean {
  if (onBoard(state)) return true
  if (!facesBoard(state, dir) || (dir === -1 && stripBlockStyle(state))) return false
  const { $from } = state.selection
  if (held || $from.parent.content.size > 0 || $from.depth !== 1) return true
  const tr = state.tr.delete($from.before(), $from.after())
  const $gap = tr.doc.resolve($from.before())
  const caret = TextSelection.findFrom($gap, dir === 1 ? -1 : 1, true) ?? TextSelection.findFrom($gap, dir, true)
  if (caret) tr.setSelection(caret)
  dispatch?.(tr.scrollIntoView())
  return true
}

function writeBelow(view: EditorView): void {
  const tr = view.editable ? lineBelowBoard(view.state) : null
  if (tr) view.dispatch(tr)
}

export const boardGuard = $prose(
  () =>
    new Plugin({
      props: {
        handleKeyDown: (view, event) => {
          if (view.composing || !view.editable) return false
          if (event.key === 'Backspace' || event.key === 'Delete') {
            return eraseTowardBoard(view.state, event.key === 'Delete' ? 1 : -1, event.repeat, view.dispatch)
          }
          // 229 = 输入法接手了这一下，字随后才来
          const typing = event.keyCode === 229 || (event.key.length === 1 && !event.ctrlKey && !event.metaKey)
          if (!typing && event.key !== 'Enter') return false
          const below = event.key === 'Enter' && onBoard(view.state)
          writeBelow(view)
          return below
        },
        handlePaste: (view) => {
          writeBelow(view)
          return false // 内容照常粘，落在刚起的那一行
        },
      },
    }),
)
