/* ---------- 自己滚的容器记住滚到哪（侧栏的树、看板与表格的左右） ----------
 * 正文和集合的上下位置不归这里：那边内容会变高，记的是停在哪一块（editor/read-position.ts）。
 * 侧栏的内容是陆续到的，还没长到够滚的时候放不到位，所以每长一截再放一次，直到放到位、用户自己动了、或者到时间。 */
import { useLayoutEffect, useState, type RefObject } from 'react'
import { keep, recall } from './device-memory'

const SETTLE_MS = 3000

export function useKeptScroll(ref: RefObject<HTMLElement | null>, key: string, axis: 'scrollTop' | 'scrollLeft'): void {
  // 容器可能晚于组件出现（先画「加载中」），认元素不认挂载
  const [el, setEl] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => setEl(ref.current))
  useLayoutEffect(() => {
    if (!el) return
    const storeKey = `ramet.scroll.${key}`
    const want = Number(recall(storeKey) ?? 0)
    const place = (): void => {
      el[axis] = want
      if (Math.abs(el[axis] - want) < 1) settle()
    }
    // 子元素逐个看：容器自己的尺寸不随内容变
    const resized = new ResizeObserver(place)
    const watch = (): void => [...el.children].forEach((child) => resized.observe(child))
    const added = new MutationObserver(watch)
    let settled = false
    const settle = (): void => {
      settled = true
      resized.disconnect()
      added.disconnect()
      window.clearTimeout(timer)
    }
    const timer = window.setTimeout(settle, SETTLE_MS)
    const onScroll = (): void => {
      if (settled) keep(storeKey, el[axis] > 0 ? String(Math.round(el[axis])) : null)
    }
    const input = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const
    for (const t of input) el.addEventListener(t, settle, { passive: true })
    el.addEventListener('scroll', onScroll, { passive: true })
    added.observe(el, { childList: true })
    watch()
    place()
    return () => {
      settle()
      for (const t of input) el.removeEventListener(t, settle)
      el.removeEventListener('scroll', onScroll)
    }
  }, [el, key, axis])
}
