import { expect, test } from 'vitest'
import { splitShown } from './block-at-y'

/** 每项一个底边；null = 收起来了 */
const linear = (bottoms: (number | null)[], y: number) => ({
  above: bottoms.filter((b) => b !== null && b < y).at(-1) ?? null,
  below: bottoms.find((b) => b !== null && b >= y) ?? null,
})

test('和从头数到尾的结果一样，中间、两头有收起来的块也一样', () => {
  for (let seed = 0; seed < 400; seed++) {
    let y = 0
    const bottoms = Array.from({ length: seed % 23 }, (_, i) => ((y += 10 + ((seed * 7 + i * 13) % 30)), (seed * 31 + i * 17) % 5 < seed % 5 ? null : y))
    for (const at of [-5, 0, y / 3, y / 2, y, y + 5]) {
      expect(splitShown(bottoms.length, (i) => bottoms[i]!, (b) => b >= at)).toEqual(linear(bottoms, at))
    }
  }
})

test('一万块里只量十几块', () => {
  let asked = 0
  splitShown(10000, (i) => (asked++, i + 1), (b) => b >= 7000)
  expect(asked).toBeLessThan(16)
})
