// ---------- 看板的一列：列头（选项 / 「无值」+ 计数 + ＋）；卡片、滚到底续取、草稿、列底「新建」 ----------
// 每列一个按组取的窗口（useRowsWindow，store 按 (视图, 组) 引用计数）；计数 = 窗口的 total（这一组命中筛选的全部行，含没加载的），窗口没到时不显示。
// 列头和列分两处画：列头那一排要钉在页面顶上，不能待在左右滚的容器里（BoardView）。
// 拖放由 BoardView 一处认落点，这里只画提示：整条变色，夹在哪两张之间画横线。
import { useRef } from 'react'
import type { CollectionProp, CollectionView } from '@ramet/shared/collection-model'
import { COPY } from '../../copy'
import { Icon } from '../../icons'
import { OptionChip } from '../cells/CellView'
import { useRowsWindow, type CollectionHandle } from '../collection-store'
import { useLoadMore } from '../load-more'
import BoardCard from './BoardCard'
import DraftCard from './DraftCard'
import type { BoardColumnDef, BoardDrag, BoardDropAt } from './board-model'

const C = COPY.collection

type Props = {
  handle: CollectionHandle
  view: CollectionView
  col: BoardColumnDef
  cardProps: readonly CollectionProp[]
  spaceId: string | null
  readOnly: boolean
  dragging: BoardDrag | null
  dropAt: BoardDropAt | null
  /** 列底开着草稿 */
  drafting: boolean
  picked: ReadonlySet<string>
  /** 勾选 / ⌘ 点 = 切换；shift = 连选 */
  onPick: (rowId: string, shift: boolean) => void
  onOpenRow: (rowId: string) => void
  onMenu: (e: React.MouseEvent, rowId: string) => void
  /** 开 / 收草稿 */
  onDraft: (open: boolean) => void
  onCreate: (title: string) => void
  onRename: (rowId: string, title: string) => void
  onDragStart: (e: React.DragEvent, rowId: string) => void
  onDragEnd: () => void
}

type HeadProps = Pick<Props, 'handle' | 'view' | 'col' | 'readOnly' | 'onDraft'> & {
  /** 分组属性是状态（选项 chip 带圆点） */
  status: boolean
  /** 正拖着卡片停在这一列 */
  over: boolean
}

export function BoardColumnHead({ handle, view, col, readOnly, onDraft, status, over }: HeadProps) {
  const win = useRowsWindow(handle, view.id, { group: col.key }).window
  return (
    <div className={'cl-col-head cl-col-face' + (over ? ' is-drop-target' : '')} data-color={col.option?.color}>
      {col.option ? <OptionChip option={col.option} status={status} /> : <span className="cl-section-none">{C.group.noValue}</span>}
      {win && <span className="cl-section-count">{win.total}</span>}
      {!readOnly && (
        <button type="button" className="icon-btn cl-col-add" data-tip={C.board.add} aria-label={C.board.add} onClick={() => onDraft(true)}>
          <Icon name="plus" size={14} />
        </button>
      )}
    </div>
  )
}

export default function BoardColumn(p: Props) {
  const { handle, view, col } = p
  const rows = useRowsWindow(handle, view.id, { group: col.key })
  const win = rows.window
  const loadMore = rows.loadMore
  const sentinel = useRef<HTMLDivElement>(null)
  const manual = view.sorts.length === 0
  const cards = win?.rows ?? []

  // 列不单独滚动：哨兵相对视口判定（外层滚动容器的裁剪也算进去）
  useLoadMore(sentinel, win, loadMore, '200px')

  const target = p.dropAt?.key === col.key ? p.dropAt : null
  // 横线画在哪张卡片的前 / 后：落在列尾 = 末张之后；有排序、拖着一批时落点没有位置含义，只高亮整列
  const lineId = manual && p.dragging?.length === 1 && target ? (target.beforeId ?? cards.at(-1)?.id ?? null) : null
  const lineBelow = target?.beforeId === null
  return (
    <div className={'cl-col' + (target ? ' is-drop-target' : '')} data-col={col.key} role="group" aria-label={col.option?.name || C.group.noValue}>
      <div className="cl-col-body cl-col-face" data-color={col.option?.color}>
        {!win && <div className="collection-empty">{rows.error ? C.notFound : C.loading}</div>}
        {cards.map((row) => (
          <BoardCard
            key={row.id}
            row={row}
            props={p.cardProps}
            doc={handle.doc}
            spaceId={p.spaceId}
            readOnly={p.readOnly}
            canDrag={!p.readOnly}
            dragging={p.dragging?.some((c) => c.rowId === row.id) ?? false}
            drop={lineId === row.id ? (lineBelow ? 'after' : 'before') : null}
            picked={p.picked.has(row.id)}
            pickable={!p.readOnly}
            onPick={(shift) => p.onPick(row.id, shift)}
            onOpen={() => p.onOpenRow(row.id)}
            onMenu={(e) => p.onMenu(e, row.id)}
            onRename={(title) => p.onRename(row.id, title)}
            onSet={(propId, value) => void handle.setValues(row.id, { [propId]: value })}
            onDragStart={(e) => p.onDragStart(e, row.id)}
            onDragEnd={p.onDragEnd}
          />
        ))}
        {win?.next && (
          <div ref={sentinel} className="cl-more">
            <button type="button" className="cl-bar-btn" disabled={rows.loadingMore} onClick={loadMore}>
              {rows.loadingMore ? C.loading : C.loadMore}
            </button>
          </div>
        )}
        {win && p.drafting && <DraftCard onCreate={p.onCreate} onClose={() => p.onDraft(false)} />}
        {win && !p.readOnly && (
          <button type="button" className="cl-col-foot" onClick={() => p.onDraft(true)}>
            <Icon name="plus" size={14} />
            {C.newRow}
          </button>
        )}
      </div>
    </div>
  )
}
