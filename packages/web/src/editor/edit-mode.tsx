/* ---------- 正文的编辑方式：二选一（全局记忆） ----------
 *   rich   所见即所得：ProseMirror 块编辑器，输入前缀（`# ` `- ` `> ` …）当场成型，删掉才变回来；
 *   source 源码：CodeMirror 编辑 markdown 原文，记号全部显示（只有样式高亮，source-editor.tsx）。
 * 过程页 / 对话视图没有 markdown 编辑，照常显示所见即所得（Editor.tsx 判定）。
 * 单一所有者：当前值、记忆、订阅者都在这里。顶栏 ⋮ 菜单（EditModeItems）与设置弹窗读写同一份。
 * 存着的其它值（含已不存在的 `live`）一律读成所见即所得。 */

import { useSyncExternalStore } from 'react'
import { COPY } from '../copy'
import { keep, onMemoryOwner, recall } from '../device-memory'
import { Icon } from '../icons'

export type EditMode = 'rich' | 'source'

const KEY = 'ramet-edit-mode'

function readStored(): EditMode {
  return recall(KEY) === 'source' ? 'source' : 'rich'
}

let current: EditMode = readStored()
const listeners = new Set<() => void>()
onMemoryOwner(() => {
  current = readStored()
  listeners.forEach((l) => l())
})

export function editMode(): EditMode {
  return current
}

export function setEditMode(next: EditMode): void {
  if (next === current) return
  current = next
  keep(KEY, next)
  listeners.forEach((l) => l())
}

export function subscribeEditMode(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function useEditMode(): EditMode {
  return useSyncExternalStore(subscribeEditMode, editMode)
}

/** 顶栏 ⋮ 菜单里的一项：点亮切到源码，再点回到所见即所得 */
export function EditModeItems() {
  const on = useEditMode() === 'source'
  return (
    <button type="button" aria-pressed={on} data-tip={COPY.editMode.sourceHint} onClick={() => setEditMode(on ? 'rich' : 'source')}>
      <Icon name="code-block" className="menu-icon" />
      {COPY.editMode.source}
      {on && <Icon name="check" size={14} className="menu-check" />}
    </button>
  )
}
