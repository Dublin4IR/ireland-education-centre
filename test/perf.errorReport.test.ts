import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { report } from '../src/errorReport'
import { stopFakeSentry, useFakeSentry } from './fakeSentry'

beforeAll(useFakeSentry)
afterAll(stopFakeSentry)

// What a failing request waits for is `report` itself: the source maps and the sending come after the answer.
it('adds under 1 ms to a failing request', () => {
  const errors = Array.from({ length: 1000 }, (_, i) => Object.assign(new Error('x'), { code: `E${i}` })) // each one new, so none is skipped
  let sent = 0
  vi.spyOn(Date, 'now').mockImplementation(() => 2_000_000_000_000 + Math.floor(sent++ / 60) * 60 * 60 * 1000) // 60 an hour is the most it sends
  const start = performance.now()
  const sends = errors.map((error) => report(error))
  const each = (performance.now() - start) / errors.length
  expect(sends.every(Boolean)).toBe(true)
  expect(each).toBeLessThan(1)
})
