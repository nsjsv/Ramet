import { expect, test } from 'vitest'
import { edgeSpeed } from './edge-scroll'

test('离边远不滚；越靠边越快，拖出去也不再加；往哪头靠往哪头滚', () => {
  expect(edgeSpeed(500, 0, 1000)).toBeCloseTo(0)
  const [near, nearer, edge, past] = [940, 980, 1000, 1100].map((at) => edgeSpeed(at, 0, 1000)) as [number, number, number, number]
  expect(near).toBeGreaterThan(0)
  expect(nearer).toBeGreaterThan(near)
  expect(edge).toBeGreaterThan(nearer)
  expect(past).toBe(edge)
  expect(edgeSpeed(20, 0, 1000)).toBe(-nearer)
})
