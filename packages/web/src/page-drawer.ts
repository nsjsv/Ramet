/* ---------- 每一页右侧开着哪个抽屉 ----------
 * 评论与历史共用右侧那一块，同时只开一个，所以一页只记一个名字；回到这页时照样开着（device-memory.ts）。 */
import { useCallback, useEffect, useState } from 'react'
import { keep, recall } from './device-memory'

type Drawer = 'comments' | 'history'

const keyOf = (pageId: string): string => `ramet.drawer.${pageId}`

export const drawerWasOpen = (pageId: string, drawer: Drawer): boolean => recall(keyOf(pageId)) === drawer

/** 关上时只清自己的：换成另一个抽屉时，先开后关不会把刚开的那个抹掉 */
export function rememberDrawer(pageId: string, drawer: Drawer, open: boolean): void {
  if (open) keep(keyOf(pageId), drawer)
  else if (drawerWasOpen(pageId, drawer)) keep(keyOf(pageId), null)
}

/** 历史抽屉的开合（文档页与集合页共用） */
export function useHistoryDrawer(pageId: string | undefined): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false)
  useEffect(() => setOpen(!!pageId && drawerWasOpen(pageId, 'history')), [pageId])
  const change = useCallback(
    (next: boolean) => {
      setOpen(next)
      if (pageId) rememberDrawer(pageId, 'history', next)
    },
    [pageId],
  )
  return [open, change]
}
