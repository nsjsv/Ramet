// 按视口高度找顶层块。顶层块从上往下排，二分只量十来块；滚动、移鼠标、拖选每一下都要问，从头量到指针那里的话
// 长文档越往下越慢。收起来的块（display: none）没有位置，跳过。
import type { Node as PMNode } from '@milkdown/kit/prose/model'
import type { EditorView } from '@milkdown/kit/prose/view'

export type TopBlock = { node: PMNode; pos: number; el: HTMLElement }

/** 在 0…count-1 里找分界：reached 对看得见的项从上往下先假后真。
 *  返回最后一个假的（above）和第一个真的（below）；shown(i) 为空 = 这一项看不见 */
export function splitShown<T>(count: number, shown: (i: number) => T | null, reached: (item: T) => boolean): { above: T | null; below: T | null } {
  let above: T | null = null
  let below: T | null = null
  let lo = 0
  let hi = count
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    let i = mid
    let item = shown(i)
    while (!item && ++i < hi) item = shown(i)
    if (!item) hi = mid
    else if (reached(item)) {
      below = item
      hi = mid
    } else {
      above = item
      lo = i + 1
    }
  }
  return { above, below }
}

/** 顶层块按 reached 分成上下两半（从上往下先假后真），给出分界两边的块 */
export function splitTopBlocks(view: EditorView, reached: (el: HTMLElement) => boolean): { above: TopBlock | null; below: TopBlock | null } {
  if (view.dom.getClientRects().length === 0) return { above: null, below: null } // 对话 / 源码模式下正文整个藏着
  const blocks: { node: PMNode; pos: number }[] = []
  view.state.doc.forEach((node, pos) => blocks.push({ node, pos }))
  return splitShown(
    blocks.length,
    (i) => {
      const block = blocks[i]!
      const el = view.nodeDOM(block.pos)
      return el instanceof HTMLElement && el.getClientRects().length > 0 ? { ...block, el } : null
    },
    (block) => reached(block.el),
  )
}
