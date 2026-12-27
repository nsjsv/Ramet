/* ---------- 拖着卡片停在边上时自己滚：页面上下滚，看板左右滚 ----------
 * 浏览器自带的只认指针下最里层的滚动区（看板，只能左右滚），页面不会跟着上下滚。
 * 拖放期间没有 pointermove，指针在哪从 window 的 dragover 里取；停着不动也要接着滚，所以按帧滚。 */

/** 离边多近开始滚；越靠边越快，贴着边是 TOP_SPEED（像素 / 秒） */
const EDGE = 80
const TOP_SPEED = 1200
/** 卡了一下之后不一口气补滚 */
const MAX_STEP_MS = 50

/** 指针在 at、滚动区看得见的两头是 start 和 end 时滚多快：负 = 往回滚 */
export function edgeSpeed(at: number, start: number, end: number): number {
  const pull = (gap: number): number => Math.min(1, Math.max(0, 1 - gap / EDGE)) ** 2 * TOP_SPEED
  return pull(end - at) - pull(at - start)
}

/** 拖起来时开始，返回的函数停下 */
export function startEdgeScroll(board: HTMLElement): () => void {
  const page = board.closest('.main')
  let pointer: { x: number; y: number } | null = null
  let last = performance.now()
  // scrollTop / scrollLeft 丢小数：不够一像素的攒着
  let restX = 0
  let restY = 0
  const tick = (now: number): void => {
    const seconds = Math.min(now - last, MAX_STEP_MS) / 1000
    last = now
    if (pointer) {
      const b = board.getBoundingClientRect()
      restX += edgeSpeed(pointer.x, b.left, b.right) * seconds
      board.scrollLeft += Math.trunc(restX)
      restX %= 1
      if (page) {
        const p = page.getBoundingClientRect()
        restY += edgeSpeed(pointer.y, p.top, p.bottom) * seconds
        page.scrollTop += Math.trunc(restY)
        restY %= 1
      }
    }
    frame = requestAnimationFrame(tick)
  }
  let frame = requestAnimationFrame(tick)
  const over = (e: DragEvent): void => void (pointer = { x: e.clientX, y: e.clientY })
  // 拖出窗口就收不到 dragover 了：别按最后的位置一直滚
  const leave = (e: DragEvent): void => void (e.relatedTarget === null && (pointer = null))
  window.addEventListener('dragover', over, true)
  window.addEventListener('dragleave', leave, true)
  return () => {
    cancelAnimationFrame(frame)
    window.removeEventListener('dragover', over, true)
    window.removeEventListener('dragleave', leave, true)
  }
}
