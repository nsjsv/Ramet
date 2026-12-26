// 从 VS Code 复制来的几行代码：剪贴板里带着语言，成一个代码块；不接手的话会拆成一行一段，缩进也看不出来。

import { TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { findLang } from './code-langs'

/** 是写着语言的多行代码、光标处又放得下代码块才接手，否则返回 null */
export function pasteCodeAt(state: EditorState, data: Pick<DataTransfer, 'getData'>): Transaction | null {
  const mode = /"mode":"([^"]+)"/.exec(data.getData('vscode-editor-data'))?.[1]
  if (!mode || mode === 'plaintext' || mode === 'markdown') return null
  const text = data.getData('text/plain').replace(/\r\n?/g, '\n').replace(/\n+$/, '')
  if (!text.includes('\n')) return null
  const { $from, $to } = state.selection
  const type = state.schema.nodes.code_block!
  const inPlace = $from.sameParent($to) && $from.depth > 0 && $from.parent.type.name === 'paragraph'
  if (!inPlace || !$from.node(-1).canReplaceWith($from.index(-1), $from.indexAfter(-1), type)) return null
  const block = type.create({ language: findLang(mode)?.id ?? '' }, state.schema.text(text))
  const whole = $from.parentOffset === 0 && $to.parentOffset === $to.parent.content.size // 空段落、整段选中：换掉它
  const tr = state.tr
  if (whole) tr.replaceWith($from.before(), $from.after(), block)
  else tr.delete($from.pos, $to.pos).insert(tr.mapping.map($to.after()), block)
  const start = whole ? $from.before() : tr.mapping.map($to.after(), -1)
  return tr.setSelection(TextSelection.create(tr.doc, start + block.nodeSize - 1))
}
