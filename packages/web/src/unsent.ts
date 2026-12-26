/* ---------- 没发出去的字 ----------
 * 输入框里写了一半的话记到发出去、或者删空为止：关掉页面、切走、刷新，回来还在框里（device-memory.ts，每个人各记各的）。
 * where 认的是哪个框：对话页的输入框是 `chat:<页>`，评论的回复框是 `comment:<串>`。 */
import { keep, recall } from './device-memory'

const keyOf = (where: string): string => `ramet.unsent.${where}`

export const unsent = (where: string): string => recall(keyOf(where)) ?? ''

export function keepUnsent(where: string, text: string): void {
  keep(keyOf(where), text.trim() ? text : null)
}
