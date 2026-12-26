// 同一行的写一个接一个发。并排发出去的请求服务端不保证按先后处理，先改的后到会把后改的盖掉
// （一张卡片连着挪两次，停在了中间那列）。不同的行互不等待。

export type InOrder = <T>(ids: readonly string[], send: () => Promise<T>) => Promise<T>

export function writeOrder(): InOrder {
  const last = new Map<string, Promise<unknown>>()
  return (ids, send) => {
    const before = ids.flatMap((id) => last.get(id) ?? [])
    const mine = before.length > 0 ? Promise.allSettled(before).then(send) : send()
    for (const id of ids) last.set(id, mine)
    const done = (): void => {
      for (const id of ids) if (last.get(id) === mine) last.delete(id)
    }
    mine.then(done, done)
    return mine
  }
}
