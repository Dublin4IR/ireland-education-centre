import v8 from 'node:v8'
import vm from 'node:vm'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { loadSheet } from '../src/load/run'
import { readSheet } from '../src/load/sheet'
import { count, files, join, purge, simple, tag } from './load.helpers'
import { payloadInstance } from './helpers'

// 10 partners, 2,000 courses and 2,000 offerings through Payload, one transaction per partner.
// Memory: the strict budget is what stays alive after a forced collection, taken after each partner, so a load that
// holds on to its data fails. The peak of heapUsed also counts garbage the collector has not freed yet (it changed
// from 72 to 171 MB between machines with nothing kept), so it only has a wide ceiling against something gross.
// Measured: kept 0 to 4 MB, first load 8 to 18 s, reload 0.2 to 0.4 s, parse 200 to 500 ms on a busy machine.
let payload: Payload
const T = tag()
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(async () => {
  await purge(payload, T)
  await payload.destroy()
})

const BUDGET = { parseMs: 1000, firstLoadMs: 20_000, reloadMs: 3_000, keptMb: 25, peakMb: 400 }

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
  const res = []
  let keptMax = 0
  for (const p of sheet.partners) {
    res.push(...(await loadSheet(payload, { ...sheet, partners: [p] })))
    gc()
    keptMax = Math.max(keptMax, process.memoryUsage().heapUsed - heap0)
  }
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
  const peakMb = (peak - heap0) / 1e6
  const keptMb = Math.max(keptMax, process.memoryUsage().heapUsed - heap0) / 1e6
  console.info(`load perf: parse ${parseMs.toFixed(0)} ms, first ${firstMs.toFixed(0)} ms, reload ${reloadMs.toFixed(0)} ms, peak +${peakMb.toFixed(0)} MB, kept after gc ${keptMb.toFixed(0)} MB`)
  expect(parseMs).toBeLessThan(BUDGET.parseMs)
  expect(firstMs).toBeLessThan(BUDGET.firstLoadMs)
  expect(reloadMs).toBeLessThan(BUDGET.reloadMs)
  expect(keptMb).toBeLessThan(BUDGET.keptMb)
  expect(peakMb).toBeLessThan(BUDGET.peakMb)
}, 600_000)

// Publishing also makes the counted link of each course (src/site/courseLink.ts). Measured: 3.4 s on a busy machine, against 1.2 s without the links.
it('publishes 200 courses with their counted links within the budget', async () => {
  const name = `${T} Live`
  const from = performance.now()
  const [result] = await loadSheet(payload, readSheet(files(simple(name, 200))), { publish: true })
  const ms = performance.now() - from
  expect(result.error).toBeUndefined()
  const { rows } = await payload.db.pool.query('SELECT count(*)::int AS n FROM short_links l JOIN courses c ON c.id = l.course_id JOIN partners p ON p.id = c.partner_id WHERE p.name = $1', [name])
  expect(rows[0].n).toBe(200)
  console.info(`publish perf: ${ms.toFixed(0)} ms for 200 courses`)
  expect(ms).toBeLessThan(10_000)
}, 60_000)
