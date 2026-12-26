// 刚自动变成标题、列表、粗体，马上 Ctrl+Z：变回打的那几个字（`- `、`**重点**`），再按才是撤销打字。
// 撤销栈按停顿合并，不接手的话刚打的字会连着格式一起没。只管紧接着的那一下，再动一次就交还给撤销栈。

import { customInputRulesKey } from '@milkdown/kit/prose'
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@milkdown/kit/prose/state'
import { Transform } from '@milkdown/kit/prose/transform'
import type { Node as PMNode } from '@milkdown/kit/prose/model'

/** 变格式之前的文档，和触发它的那个字要落在哪 */
type Typed = { doc: PMNode; from: number; to: number; text: string }

const key = new PluginKey<Typed | null>('RAMET_FORMAT_UNDO')

export function formatUndoPlugin(): Plugin<Typed | null> {
  return new Plugin<Typed | null>({
    key,
    state: {
      init: () => null,
      apply: (tr, prev, old) => {
        const rule = tr.getMeta(customInputRulesKey) as Omit<Typed, 'doc'> | undefined
        if (rule) return { doc: old.doc, from: rule.from, to: rule.to, text: rule.text }
        if (tr.getMeta('appendedTransaction')) return prev // 跟着这次变化补的块 id、拆开的列表
        return tr.docChanged || tr.selectionSet ? null : prev
      },
    },
  })
}

export function undoFormat(state: EditorState, dispatch?: (tr: Transaction) => void): boolean {
  const typed = key.getState(state)
  if (!typed) return false
  if (!dispatch) return true
  const { from, to } = typed
  const text = typed.text === '\n' ? '' : typed.text // 回车触发的（``` 之后）：回车本来就没打进去
  const marks = typed.doc.resolve(from).marks()
  const want = text ? new Transform(typed.doc).replaceWith(from, to, state.schema.text(text, marks)).doc : typed.doc
  // 只换变了的那几个顶层块，别的块连同协同那边的对应关系都不动
  const now = state.doc
  let head = 0
  while (head < Math.min(now.childCount, want.childCount) && now.child(head).eq(want.child(head))) head++
  let tail = 0
  while (tail < Math.min(now.childCount, want.childCount) - head && now.child(now.childCount - 1 - tail).eq(want.child(want.childCount - 1 - tail))) tail++
  const span = (doc: PMNode): [number, number] => {
    let start = 0
    for (let i = 0; i < head; i++) start += doc.child(i).nodeSize
    let end = doc.content.size
    for (let i = 0; i < tail; i++) end -= doc.child(doc.childCount - 1 - i).nodeSize
    return [start, end]
  }
  const [a, b] = span(now)
  const [c, d] = span(want)
  const tr = state.tr.replaceWith(a, b, want.slice(c, d).content)
  dispatch(tr.setSelection(TextSelection.create(tr.doc, from + text.length)).scrollIntoView())
  return true
}
