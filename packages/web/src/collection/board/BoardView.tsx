// ---------- 看板视图 ----------
// 按视图的 groupBy（状态 / 单选）分列，「无值」列在最前；每列各自取窗口（BoardColumn）。
// - 拖卡片：跨列改分组属性的值；无排序时同时落在指针处（一次 PATCH set + after / before）；有排序时列内不能拖、跨列只改值；
//   拖选中的卡片 = 拖整批，只换列；落回原处什么都不发（board-model 的 dropPlan）。
//   落点、提示、边上自己滚在 use-card-drag.ts。鼠标放下后页面停在原地，不去找那张卡片；键盘挪的才跟过去。
// - 列名那一排钉在顶栏下面。看板自己左右滚，里面的东西钉不到页面上，所以列名是另外一排，左右跟着看板走。
// - 右键卡片出行菜单，最上面是能换去的列；焦点在卡片上时方向键 / hjkl 走卡片，加 Alt 挪卡片，退格删除，回车打开。
//   拖、菜单、键盘都经 board-moves.ts 写，⌘Z / ⌘⇧Z 撤销重做；动过的卡片拿着焦点，接着按键就行。
// - 列内「＋」：列底出一张草稿，写了标题回车才建（带上这一列的值，无值列不带），接着又是一张草稿；没写就不建。
// - 卡片上直接改标题和属性（BoardCard），打开行页面走卡片的「打开」按钮；viewer 点卡片就是打开。
// - 没分组（或分组属性已不能分列）：空状态，可点选分组属性；viewer 只看提示。
// - 多选（collection/selection.ts）：⌘ / Ctrl 点卡片切换（卡片上不放勾选框），Shift 点从锚点连选（列从左到右、列内从上到下的已加载卡片），
//   列的空白处拖动框选；选中后上方出批量操作栏（BulkBar）。
// 改变布局的动画用 motion.ts 的 flipKeyed()（换列的卡片会被 React 重建，要按 id 认），不做 width / height / margin 过渡。
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { flushSync } from 'react-dom'
import type * as Y from 'yjs'
import type { CollectionRow, CollectionSchema, CollectionView } from '@ramet/shared/collection-model'
import { COPY } from '../../copy'
import type { MenuEntry } from '../../handle-menu'
import { Icon } from '../../icons'
import { useKeptScroll } from '../../kept-scroll'
import { flipKeyed } from '../../motion'
import { toast } from '../../ui/toast'
import BulkBar from '../BulkBar'
import { useCollectionPages, type CollectionHandle } from '../collection-store'
import { useMarquee } from '../marquee'
import { InBulkSlot } from '../bulk-slot'
import { useEscapeClear, useRowPicking } from '../selection'
import { TYPE_ICON } from '../prop-meta'
import { trashRowsConfirmed } from '../row-actions'
import { openRowMenu, rowMenuPoint, useRowMenu } from '../row-menu'
import { groupChoices, setGroupBy } from '../schema-ops'
import BoardColumn, { BoardColumnHead } from './BoardColumn'
import { boardColumns, cardProps, spotIn, stepNeighbors, type BoardCardRef, type BoardDrag, type BoardDropPlan } from './board-model'
import { createCardMoves, type CardMove } from './board-moves'
import { useCardDrag } from './use-card-drag'

const C = COPY.collection

type Props = {
  handle: CollectionHandle
  schema: CollectionSchema
  view: CollectionView
  readOnly: boolean
  spaceId: string | null
  onOpenRow: (rowId: string) => void
}

/** 看板还不能分列：说明 + 可选的分组属性（viewer 只看说明） */
function BoardSetup({ doc, schema, view, readOnly }: { doc: Y.Doc; schema: CollectionSchema; view: CollectionView; readOnly: boolean }) {
  const choices = groupChoices(schema)
  return (
    <div className="cl-board-setup">
      <div className="cl-board-setup-head">
        <Icon name="columns" size={16} />
        <span>{C.board.needGroup}</span>
      </div>
      {!readOnly && choices.length > 0 && (
        <div className="cl-board-choices">
          <span>{C.board.pickGroup}</span>
          {choices.map((prop) => (
            <button key={prop.id} type="button" className="cl-bar-btn" onClick={() => setGroupBy(doc, view.id, prop.id)}>
              <Icon name={TYPE_ICON[prop.type]} size={14} />
              {prop.name || C.types[prop.type]}
            </button>
          ))}
        </div>
      )}
      {!readOnly && choices.length === 0 && <div className="cl-hint">{C.group.empty}</div>}
    </div>
  )
}

/** 方向键与 hjkl：按键位认（e.code），加了 Alt 时 e.key 在 Mac 上是别的字符 */
const DIRECTIONS: Record<string, { x: -1 | 1; y: 0 } | { x: 0; y: -1 | 1 } | undefined> = {
  ArrowLeft: { x: -1, y: 0 },
  ArrowRight: { x: 1, y: 0 },
  ArrowUp: { x: 0, y: -1 },
  ArrowDown: { x: 0, y: 1 },
  KeyH: { x: -1, y: 0 },
  KeyL: { x: 1, y: 0 },
  KeyK: { x: 0, y: -1 },
  KeyJ: { x: 0, y: 1 },
}

export default function BoardView({ handle, schema, view, readOnly, spaceId, onOpenRow }: Props) {
  const board = useMemo(() => boardColumns(schema, view), [schema, view])
  const props = useMemo(() => cardProps(schema, view), [schema, view])
  /** 正在写草稿的列 */
  const [draft, setDraft] = useState<string | null>(null)
  const [moves] = useState(() => createCardMoves(handle))
  const menu = useRowMenu()
  const pages = useCollectionPages()
  const boardRef = useRef<HTMLDivElement>(null)
  const headsRef = useRef<HTMLDivElement>(null)
  const frameRef = useRef<HTMLDivElement>(null)
  useKeptScroll(boardRef, view.id, 'scrollLeft')
  const picking = useRowPicking()
  const { picked, prune, clear } = picking

  // 选中的卡片被删 / 挪走 / 不在任何已加载的窗口里了：摘掉（窗口由各列 watch，这里只听变化）
  useEffect(() => handle.subscribe(() => prune((id) => handle.findRow(id) !== undefined)), [handle, prune])
  useEscapeClear(picked.size > 0, clear)

  /** 一列已加载的卡片 */
  const cardsIn = useCallback((key: string): readonly CollectionRow[] => handle.windowState(view.id, { group: key }).window?.rows ?? [], [handle, view.id])
  /** 所有已加载的卡片，列从左到右、列内从上到下 */
  const loaded = useCallback(
    (): BoardCardRef[] => (board?.columns ?? []).flatMap((col) => cardsIn(col.key).map((r) => ({ rowId: r.id, from: col.key }))),
    [board, cardsIn],
  )
  const marquee = useMarquee({
    root: boardRef,
    item: '[data-card]',
    idOf: (el) => el.dataset.card,
    avoid: '.cl-card, .cl-cell-pop, .cl-col-foot, .cl-more',
    disabled: readOnly || !board,
    current: () => picking.picked,
    onBox: picking.setBox,
    onClick: clear,
  })

  const drag = useCardDrag({ frame: frameRef, board: boardRef, view, cardsIn, onDrop: (cards, key, plan) => dropped(cards, key, plan) })

  if (!board) return <BoardSetup doc={handle.doc} schema={schema} view={view} readOnly={readOnly} />

  const cardEl = (rowId: string): HTMLElement | null => boardRef.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(rowId)}"]`) ?? null
  /** 会改变布局的动作：卡片、草稿、列底按钮从原处滑到新位置 */
  const animate = (run: () => void): void => {
    const read = (): [string, Element][] =>
      [...(boardRef.current?.querySelectorAll<HTMLElement>('.cl-col') ?? [])].flatMap((col) =>
        [...col.querySelectorAll<HTMLElement>('.cl-card, .cl-col-foot, .cl-more')].map((el): [string, Element] => [el.dataset.card ?? `${col.dataset.col}/${el.className}`, el]),
      )
    flipKeyed(read, () => flushSync(run))
  }
  const focusCard = (rowId: string | undefined): void => {
    const el = rowId === undefined ? null : cardEl(rowId)
    if (!el) return
    el.focus({ preventScroll: true })
    // 刚挪过的卡片还在滑，这时量到的是半路上的位置：滑到了再滚；这中间焦点又走了就算了
    const slides = el.getAnimations()
    void Promise.allSettled(slides.map((a) => a.finished)).then(() => {
      if (document.activeElement === el) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: slides.length > 0 ? 'smooth' : 'auto' })
    })
  }
  /** 挪卡片：动画 + 记撤销 + 焦点跟着走（页面不动；键盘挪的由 focusCard 再滚过去） */
  const move = (list: CardMove[]): void => {
    const [first] = list
    if (!first) return
    animate(() => moves.run(list))
    // 挪进被筛掉的那一列，卡片就收走了：焦点留在看板上，⌘Z 才收得到
    ;(cardEl(first.rowId) ?? frameRef.current)?.focus({ preventScroll: true })
  }
  /** 动作作用于哪些卡片：这一张在选中的一批里 = 整批，这一张排最前 */
  const batch = (rowId: string, from: string): BoardDrag => [
    { rowId, from },
    ...(picked.has(rowId) ? loaded().filter((c) => c.rowId !== rowId && picked.has(c.rowId)) : []),
  ]
  /** 换到另一列：只改值，手动顺序不动 */
  const regroup = (cards: readonly BoardCardRef[], key: string): void =>
    move(
      cards
        .filter((c) => c.from !== key)
        .map((c) => ({ rowId: c.rowId, prop: board.prop.id, before: { key: c.from, at: null }, after: { key, at: null } })),
    )

  const dropped = (cards: BoardDrag, key: string, plan: BoardDropPlan): void =>
    move(
      cards
        .filter((c) => plan.rowIds.includes(c.rowId))
        .map((c) => ({
          rowId: c.rowId,
          prop: board.prop.id,
          before: { key: c.from, at: plan.neighbors && spotIn(cardsIn(c.from), c.rowId) },
          after: { key, at: plan.neighbors },
        })),
    )

  const showDraft = (key: string, open: boolean): void => animate(() => setDraft((cur) => (open ? key : cur === key ? null : cur)))

  const create = (key: string, title: string): void => {
    const set = key && view.groupBy ? { [view.groupBy]: key } : undefined
    // 乐观新建：卡片立即出现，不等服务端
    let id: string | undefined
    animate(() => (id = handle.createRow(set ? { title, set } : { title }, { viewId: view.id, group: key })?.id))
    // 被筛选挡住，或按排序落在还没加载的那一段：看不见就说一声，不然像没建成
    if (id !== undefined && !cardsIn(key).some((r) => r.id === id)) toast(C.board.unseen)
  }

  const openMenu = (e: MouseEvent, rowId: string, from: string): void => {
    const at = rowMenuPoint(e)
    if (!at) return
    const cards = batch(rowId, from)
    const columns = board.columns
      .filter((col) => cards.some((c) => c.from !== col.key))
      .map((col): MenuEntry => ({
        label: col.option?.name || C.group.noValue,
        icon: col.option ? { color: col.option.color } : { text: '–' },
        run: () => regroup(cards, col.key),
      }))
    openRowMenu(menu, at, { handle, spaceId, pages, ids: cards.map((c) => c.rowId), columns, onOpenRow, onDone: clear, animate })
  }

  /** 焦点在卡片上的按键 */
  const onCardKey = (e: KeyboardEvent, rowId: string): void => {
    const card = loaded().find((c) => c.rowId === rowId)
    if (!card) return
    if (e.key === 'Backspace' || e.key === 'Delete') {
      e.preventDefault()
      trashRowsConfirmed(handle, batch(rowId, card.from).map((c) => c.rowId), clear, animate)
      return
    }
    const dir = DIRECTIONS[e.code]
    if (!dir) return
    e.preventDefault()
    const rows = cardsIn(card.from)
    const at = board.columns.findIndex((c) => c.key === card.from)
    if (e.altKey) {
      const next = board.columns[at + dir.x]
      const neighbors = dir.y && view.sorts.length === 0 ? stepNeighbors(rows, rowId, dir.y) : null
      if (dir.x && next) regroup(batch(rowId, card.from), next.key)
      if (neighbors) move([{ rowId, prop: board.prop.id, before: { key: card.from, at: spotIn(rows, rowId) }, after: { key: card.from, at: neighbors } }])
      return focusCard(rowId)
    }
    if (!dir.x) return focusCard(rows[rows.findIndex((r) => r.id === rowId) + dir.y]?.id)
    // 左右：跳过空列，落在高度最接近的那张上
    const top = cardEl(rowId)?.getBoundingClientRect().top ?? 0
    for (let i = at + dir.x; board.columns[i]; i += dir.x) {
      const tops = cardsIn(board.columns[i]!.key).map((r) => ({ id: r.id, off: Math.abs((cardEl(r.id)?.getBoundingClientRect().top ?? Infinity) - top) }))
      if (tops.length > 0) return focusCard(tops.reduce((a, b) => (b.off < a.off ? b : a)).id)
    }
  }

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    // 弹层（portal）里的按键也沿 React 树冒泡到这里；输入框里的归输入框
    const target = e.target as HTMLElement
    if (readOnly || !e.currentTarget.contains(target) || target.closest('input, textarea') || e.nativeEvent.isComposing) return
    const mod = e.metaKey || e.ctrlKey
    const lower = e.key.toLowerCase()
    if (mod && !e.altKey && (lower === 'z' || lower === 'y')) {
      e.preventDefault()
      let back: string[] = []
      animate(() => (back = moves.replay(lower === 'y' || e.shiftKey)))
      focusCard(back[0])
      return
    }
    if (mod || e.shiftKey) return
    if (target.dataset.card) onCardKey(e, target.dataset.card)
    // 焦点在看板空白处：先走到第一张
    else if (target === e.currentTarget && DIRECTIONS[e.code]) {
      e.preventDefault()
      focusCard(loaded()[0]?.rowId)
    }
  }

  return (
    <>
      {picked.size > 0 && !readOnly && (
        <InBulkSlot>
          <BulkBar
            handle={handle}
            schema={schema}
            spaceId={spaceId}
            picked={picked}
            onClear={clear}
            animate={animate}
          />
        </InBulkSlot>
      )}
      {marquee.layer}
      {/* tabIndex：点看板空白处也算焦点在看板里，⌘Z 才收得到 */}
      <div ref={frameRef} className="cl-board-frame" tabIndex={-1} onKeyDown={onKeyDown}>
        <div
          ref={headsRef}
          className="cl-board-heads"
          onWheel={(e) => {
            if (boardRef.current) boardRef.current.scrollLeft += e.deltaX
          }}
        >
          {board.columns.map((col) => (
            <BoardColumnHead
              key={col.key}
              handle={handle}
              view={view}
              col={col}
              status={board.prop.type === 'status'}
              readOnly={readOnly}
              over={drag.dropAt?.key === col.key}
              onDraft={(open) => showDraft(col.key, open)}
            />
          ))}
        </div>
        <div
          ref={boardRef}
          className="cl-board"
          onPointerDown={marquee.onPointerDown}
          onScroll={(e) => {
            if (headsRef.current) headsRef.current.scrollLeft = e.currentTarget.scrollLeft
          }}
        >
          {board.columns.map((col) => (
            <BoardColumn
              key={col.key}
              handle={handle}
              view={view}
              col={col}
              cardProps={props}
              spaceId={spaceId}
              readOnly={readOnly}
              dragging={drag.dragging}
              dropAt={drag.dropAt}
              drafting={draft === col.key}
              picked={picked}
              onPick={(rowId, shift) => picking.pick(rowId, shift, loaded().map((c) => c.rowId))}
              onOpenRow={onOpenRow}
              onMenu={(e, rowId) => openMenu(e, rowId, col.key)}
              onDraft={(open) => showDraft(col.key, open)}
              onCreate={(title) => create(col.key, title)}
              onRename={(rowId, title) => {
                // 只敲了空白 = 没起名：不发改名（改名会触发一次全站页面列表重拉）
                if (title.trim()) void handle.renameRow(rowId, title)
              }}
              onDragStart={(e, rowId) => drag.start(e, batch(rowId, col.key))}
              onDragEnd={drag.end}
            />
          ))}
        </div>
      </div>
    </>
  )
}
