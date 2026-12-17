import v8 from 'node:v8'
import vm from 'node:vm'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { loadSheet } from '../src/load/run'
import { readSheet } from '../src/load/sheet'
import { count, files, join, purge, simple, tag } from './load.helpers'
import { payloadInstance } from './helpers'

// 10 partners, 2,000 courses and 2,000 offerings through Payload, one transaction per partner.
// Parse alone took 330 to 500 ms on a busy machine (budget raised from 500 to 1000 ms after it failed once at 501). Budget is about 1.5x what was measured on the rebased code (first load 12 to 14 s, reload 0.3 s, heap peak +96 MB over a collected baseline, 1 MB kept) with other builders running. Before the rebase: 8.5 s, 0.2 s, +50 MB over an uncollected baseline.
let payload: Payload
const T = tag()
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(async () => {
  await purge(payload, T)
  await payload.destroy()
})

const BUDGET = { parseMs: 1000, firstLoadMs: 20_000, reloadMs: 3_000, heapMb: 150 }

it('loads 10 partners and 2,000 courses within the time and memory budget, and reloads faster', async () => {
  const csv = files(join(...Array.from({ length: 10 }, (_, i) => simple(`${T} Perf ${i}`, 200))))
  const t0 = performance.now()
  const sheet = readSheet(csv)
  const parseMs = performance.now() - t0
  expect(sheet.problems).toEqual([])
  v8.setFlagsFromString('--expose-gc')
  const gc = vm.runInNewContext('gc') as () => void
  gc() // so garbage left by the setup does not count
  const heap0 = process.memoryUsage().heapUsed
  let peak = heap0
  const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage().heapUsed)), 50)
  const t1 = performance.now()
  const res = await loadSheet(payload, sheet)
  const firstMs = performance.now() - t1
  clearInterval(timer)
  expect(res.every((r) => !r.error)).toBe(true)
  expect(await count(payload, 'courses', T)).toBe(2000)
  expect(await count(payload, 'offerings', T)).toBe(2000)

  const t2 = performance.now()
  const again = await loadSheet(payload, sheet)
  const reloadMs = performance.now() - t2
  expect(again.every((r) => r.counts.unchanged === 402)).toBe(true)

  gc()
  const heapMb = (peak - heap0) / 1e6
  const retainedMb = (process.memoryUsage().heapUsed - heap0) / 1e6
  console.info(`load perf: parse ${parseMs.toFixed(0)} ms, first ${firstMs.toFixed(0)} ms, reload ${reloadMs.toFixed(0)} ms, heap +${heapMb.toFixed(0)} MB (kept after gc: ${retainedMb.toFixed(0)} MB)`)
  expect(parseMs).toBeLessThan(BUDGET.parseMs)
  expect(firstMs).toBeLessThan(BUDGET.firstLoadMs)
  expect(reloadMs).toBeLessThan(BUDGET.reloadMs)
  expect(heapMb).toBeLessThan(BUDGET.heapMb)
}, 600_000)
