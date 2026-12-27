/* ---------- 拖卡片：落在哪、画什么提示、松手 ----------
 * 横着看在哪一列，竖着看夹在哪两张之间。一列从列名往下一直到窗口底都算：别的列很长时，短的列早就滚过去了，
 * 旁边和下面的空白也要放得进。
 * 所以拖着的时候整个窗口的 dragover / drop 都在这里收，也不往下传：正文编辑器见了会画插入线，可卡片放不进正文。
 * 拖的是哪几张只记在组件里（同表格拖行），不进 dataTransfer 的自定义类型。 */
import { useEffect, useRef, useState, type DragEvent as ReactDragEvent, type RefObject } from 'react'
import type { CollectionRow, CollectionView } from '@ramet/shared/collection-model'
import { COPY } from '../../copy'
import { canDrop, dropPlan, type BoardDrag, type BoardDropAt, type BoardDropPlan } from './board-model'
import { startEdgeScroll } from './edge-scroll'

const C = COPY.collection

type Options = {
  /** 列名和列的外框 */
  frame: RefObject<HTMLElement | null>
  /** 左右滚的那一层 */
  board: RefObject<HTMLElement | null>
  view: CollectionView
  /** 一列已加载的卡片 */
  cardsIn: (key: string) => readonly CollectionRow[]
  onDrop: (drag: BoardDrag, key: string, plan: BoardDropPlan) => void
}

/** 拖一批时跟着指针的不是抓着的那一张，而是「N 张卡片」。浏览器在 dragstart 里就截好了图，元素下一帧就能撤 */
function dragCount(data: DataTransfer, count: number): void {
  const el = document.createElement('div')
  el.className = 'cl-drag-count'
  el.textContent = C.board.dragging(count)
  document.body.appendChild(el)
  data.setDragImage(el, 12, 12)
  requestAnimationFrame(() => el.remove())
}

export function useCardDrag({ frame, board, view, cardsIn, onDrop }: Options) {
  const [dragging, setDragging] = useState<BoardDrag | null>(null)
  const [dropAt, setDropAt] = useState<BoardDropAt | null>(null)
  const starting = useRef(0)

  const start = (e: ReactDragEvent, drag: BoardDrag): void => {
    if (drag.length > 1) dragCount(e.dataTransfer, drag.length)
    // 推迟一帧再变淡：dragstart 里同步改样式，浏览器截的拖动影像也会是淡的
    starting.current = requestAnimationFrame(() => setDragging(drag))
  }
  const end = (): void => {
    cancelAnimationFrame(starting.current)
    setDragging(null)
    setDropAt(null)
  }

  /** 指针下的落点；看板上面、左右两边、别的看板上 = null */
  const pointAt = (e: DragEvent): BoardDropAt | null => {
    const own = frame.current
    const area = own?.getBoundingClientRect()
    const over = e.target instanceof Node ? (e.target instanceof Element ? e.target : e.target.parentElement) : null
    const other = over?.closest('.cl-board-frame')
    if (!own || !area || e.clientX < area.left || e.clientY < area.top || (other && other !== own)) return null
    const col = [...own.querySelectorAll<HTMLElement>('.cl-col')].find((el) => e.clientX < el.getBoundingClientRect().right)
    if (!col) return null
    const next = [...col.querySelectorAll<HTMLElement>('[data-card]')].find((el) => {
      const r = el.getBoundingClientRect()
      return e.clientY < r.top + r.height / 2
    })
    return { key: col.dataset.col ?? '', beforeId: next?.dataset.card ?? null }
  }

  useEffect(() => (dragging && board.current ? startEdgeScroll(board.current) : undefined), [dragging, board])

  // 每次渲染重挂（只是增删几个监听）：视图、卡片拖到一半也会变
  useEffect(() => {
    if (!dragging) return
    const onOver = (e: DragEvent): void => {
      e.stopPropagation()
      const at = pointAt(e)
      if (at && canDrop(view, dragging, at.key)) {
        e.preventDefault()
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      }
      // 落回原处、这一列不接：不画提示
      const next = at && dropPlan(view, dragging, at, cardsIn(at.key)) ? at : null
      setDropAt((cur) => (cur && next && cur.key === next.key && cur.beforeId === next.beforeId ? cur : next))
    }
    const onLeave = (e: DragEvent): void => {
      if (e.relatedTarget === null) setDropAt(null)
    }
    const drop = (e: DragEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      const at = pointAt(e)
      const plan = at && dropPlan(view, dragging, at, cardsIn(at.key))
      end()
      if (plan) onDrop(dragging, at.key, plan)
    }
    window.addEventListener('dragover', onOver, true)
    window.addEventListener('dragleave', onLeave, true)
    window.addEventListener('drop', drop, true)
    return () => {
      window.removeEventListener('dragover', onOver, true)
      window.removeEventListener('dragleave', onLeave, true)
      window.removeEventListener('drop', drop, true)
    }
  })

  return { dragging, dropAt, start, end }
}
