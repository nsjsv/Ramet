import { expect, test } from 'vitest'
import { writeOrder } from './write-order'

/** 记下什么时候真的发出去，由用例决定什么时候回来 */
function wire() {
  const sent: string[] = []
  const back = new Map<string, { ok: () => void; bad: () => void }>()
  const send = (name: string) => () => {
    sent.push(name)
    return new Promise<string>((resolve, reject) => back.set(name, { ok: () => resolve(name), bad: () => reject(new Error(name)) }))
  }
  return { sent, back, send }
}
const settle = (): Promise<void> => new Promise((r) => setTimeout(r))

test('同一行：前一个回来了才发后一个，前一个失败也接着发', async () => {
  const { sent, back, send } = wire()
  const inOrder = writeOrder()
  const first = inOrder(['a'], send('一'))
  const second = inOrder(['a'], send('二'))
  void inOrder(['a'], send('三'))
  expect(sent).toEqual(['一'])
  back.get('一')!.bad()
  await expect(first).rejects.toThrow('一')
  await settle()
  expect(sent).toEqual(['一', '二'])
  back.get('二')!.ok()
  expect(await second).toBe('二')
  await settle()
  expect(sent).toEqual(['一', '二', '三'])
})

test('不同的行不等；一批里有哪行在途就等哪行', async () => {
  const { sent, back, send } = wire()
  const inOrder = writeOrder()
  void inOrder(['a'], send('甲'))
  void inOrder(['b'], send('乙'))
  void inOrder(['a', 'b', 'c'], send('一批'))
  void inOrder(['d'], send('丁'))
  expect(sent).toEqual(['甲', '乙', '丁'])
  back.get('甲')!.ok()
  await settle()
  expect(sent).toEqual(['甲', '乙', '丁'])
  back.get('乙')!.ok()
  await settle()
  expect(sent.at(-1)).toBe('一批')
})
