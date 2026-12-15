import { createLocalReq, type Payload } from 'payload'
import type { ChildProcess } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { exportPdf } from '../src/accounts/exportPdf'
import { exportPerson, MAX_SIGN_INS } from '../src/accounts/exportPerson'
import { newAccount } from './accounts.helpers'
import { publish } from './facts.helpers'
import { payloadInstance } from './helpers'

const started = vi.hoisted(() => [] as ChildProcess[])
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  const execFile = (...args: [string, string[], object, () => void]) => {
    const child = real.execFile(...args)
    started.push(child)
    return child
  }
  return { ...real, execFile }
})
// The most memory the PDF process has held so far, from Linux (as in CI and on Vercel).
const peak = () => {
  try {
    return Number(readFileSync(`/proc/${started.at(-1)?.pid}/status`, 'utf8').match(/VmHWM:\s+(\d+)/)?.[1] ?? 0) / 1000
  } catch {
    return 0 // not started yet, or ended
  }
}

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows

// An account someone attacks for months (its sign-in log has no limit), that also saved 2,000 courses.
it('50,000 sign-in tries and 2,000 saved courses stay under 3 seconds, 300 MB in the server, 300 MB in the PDF process and the 4.5 MB answer limit', async () => {
  const { id } = await newAccount(payload)
  const course = await publish(payload, 'courses')
  const mark = `perf-export-${id}`
  try {
    const [{ hash }] = await q('SELECT hash FROM accounts WHERE id = $1', [id])
    await q(`INSERT INTO signin_log (account_id, success, at) SELECT $1, false, now() - g * interval '1 minute' FROM generate_series(1, 50000) g`, [id])
    await q(`INSERT INTO courses SELECT (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid(), 'slug', $2 || '-' || g))).*
      FROM courses c, generate_series(1, 2000) g WHERE c.id = $1`, [course.id, mark])
    await q(`INSERT INTO saved_items (account_id, course_id) SELECT $1, id FROM courses WHERE slug LIKE $2 || '-%'`, [id, mark])
    const req = await createLocalReq({ user: { id, collection: 'accounts' } as never }, payload)
    const memory = process.memoryUsage.rss()
    const start = performance.now()
    const data = (await exportPerson(req, { id } as never, hash))!
    let pdfMemory = 0
    const watch = setInterval(() => (pdfMemory = Math.max(pdfMemory, peak())), 5)
    const pdf = await exportPdf(data).finally(() => clearInterval(watch))
    const ms = performance.now() - start
    const json = Buffer.byteLength(JSON.stringify(data, null, 2))
    const grown = (process.memoryUsage.rss() - memory) / 1e6
    const measured = JSON.stringify({ ms, json, pdf: pdf.length, grown, pdfMemory })
    expect(data.signIns.newest).toHaveLength(MAX_SIGN_INS)
    expect(data.signIns.total).toBe(50_000)
    expect(data.savedItems).toHaveLength(2000)
    expect(data.savedItems[0].title, 'read as the student').toBeTruthy()
    expect(json, measured).toBeLessThan(2_500_000)
    expect(pdf.length, measured).toBeLessThan(2_500_000)
    expect(ms, measured).toBeLessThan(3000)
    expect(grown, measured).toBeLessThan(300)
    expect(pdfMemory, measured).toBeLessThan(300)
    expect(pdfMemory, 'it was measured').toBeGreaterThan(50)
  } finally {
    await q('DELETE FROM signin_log WHERE account_id = $1', [id])
    await q('DELETE FROM saved_items WHERE account_id = $1', [id])
    await q(`DELETE FROM courses WHERE slug LIKE $1 || '-%'`, [mark])
  }
})
