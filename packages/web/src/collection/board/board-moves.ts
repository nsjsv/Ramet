// ---------- 看板上挪卡片：拖放、右键菜单、键盘三条路都走这里，挪一次记一步撤销 ----------
// 一步 = 这次挪的每张卡片从哪来、到哪去（在哪一列、夹在谁中间）；撤销 / 重做就是再放一次。
// 一批卡片一次请求改完分组属性，不动各自的手动顺序，撤销回原列时自然回到原位。
import type { CollectionHandle } from '../collection-store'
import { createUndoStack } from '../undo'
import type { Between } from './board-model'

/** 放在哪：列（分组属性的值），at = 夹在哪两张中间（null = 不动手动顺序） */
export type Spot = { key: string; at: Between | null }
/** prop = 当时按哪个属性分列：视图后来换了分组，撤销改的仍是当时那个 */
export type CardMove = { rowId: string; prop: string; before: Spot; after: Spot }

/** 把每张卡片放到 where 给的地方 */
function place(handle: CollectionHandle, moves: readonly CardMove[], where: (m: CardMove) => Spot): void {
  const byColumn = new Map<string, CardMove[]>()
  for (const move of moves) {
    const { key, at } = where(move)
    const set = { [move.prop]: key || null }
    // 邻居后来被删了、挪走了：只换列
    const after = at?.after && handle.findRow(at.after) ? at.after : null
    const before = at?.before && handle.findRow(at.before) ? at.before : null
    if (after || before) void handle.moveRow(move.rowId, after, before, move.before.key === move.after.key ? undefined : set)
    else if (move.before.key !== move.after.key) byColumn.set(key, [...(byColumn.get(key) ?? []), move])
  }
  for (const [key, group] of byColumn) {
    const prop = group[0]!.prop
    void handle.setValuesMany(group.map((m) => m.rowId), { [prop]: key || null })
  }
}

export type CardMoves = {
  run: (moves: CardMove[]) => void
  /** 撤销 / 重做一步，返回动过的卡片；没有可退的 = 空 */
  replay: (redo: boolean) => string[]
}

export function createCardMoves(handle: CollectionHandle): CardMoves {
  const history = createUndoStack<CardMove>()
  return {
    run: (moves) => {
      place(handle, moves, (m) => m.after)
      history.push(moves)
    },
    replay: (redo) => {
      const step = (redo ? history.redo() : history.undo()) ?? []
      place(handle, step, (m) => (redo ? m.after : m.before))
      return step.map((m) => m.rowId)
    },
  }
}
