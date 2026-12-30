import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { ANSWERS, applicant } from './applications.helpers'
import { fakeMail, waiting } from './accounts.helpers'
import { statements } from './connections.helpers'
import { payloadInstance } from './helpers'
import { newTab, wait } from './typedText.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Saving some of the answers (S1) may cost a transaction and a lock more than writing the whole set did: BEGIN, the account,
// the application, COMMIT. Measured before it was built, 29 Dec 2026, over 9,000 applications with 2 KB of answers each.
const WAS = { save: 3, send: 15 }
const MORE = { save: 4, send: 1 }
const PAGES = 60 // 34 before; each lock reads 4 more

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  await payload.db.pool.query(`
    INSERT INTO applications (status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, answers, submitted_at, closed_at, outcome, created_at)
    SELECT 'refused', 'Typed', 'perf-typed@test.invalid', 'P', 'C', 'C', 9, 2027, jsonb_build_object('note', (SELECT string_agg(md5(g::text || i), '') FROM generate_series(1, 64) i)), now(), now(), 'other', now() - g * interval '1 minute'
    FROM generate_series(1, 9000) g`)
  await payload.db.pool.query('ANALYZE applications')
})
afterAll(async () => {
  await payload.db.pool.query(`DELETE FROM applications WHERE student_email = 'perf-typed@test.invalid'`)
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) applications')
  await payload.destroy()
})

// The pages each statement on `applications` reads, asked again with EXPLAIN in a transaction that is undone.
const caught = async (run: () => Promise<{ status: number }>) => {
  const { prototype } = (payload.db.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
  const real = prototype.query
  const sent: { text: string; values: unknown[] }[] = []
  prototype.query = function (...args) {
    const [first, values] = args as [string | { text: string; values?: unknown[] }, unknown[]?]
    sent.push(typeof first === 'string' ? { text: first, values: values ?? [] } : { text: first.text, values: values ?? first.values ?? [] })
    return real.apply(this, args)
  }
  try {
    expect((await run()).status).toBe(200)
  } finally {
    prototype.query = real
  }
  const costs: { text: string; pages: number }[] = []
  for (const { text, values } of sent.filter((s) => /^\s*(select|update|with|insert)/i.test(s.text) && /applications|accounts/.test(s.text))) {
    const c = await payload.db.pool.connect()
    try {
      await c.query('BEGIN')
      const { Plan } = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0]
      costs.push({ text: text.slice(0, 80), pages: Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks'] })
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
  }
  return costs
}

const filled = async () => {
  const s = await applicant(payload)
  const id = await s.start()
  await s.answer(id, { ...ANSWERS, note: 'x'.repeat(2000), studyGaps: 'x'.repeat(2000), workExperience: 'x'.repeat(2000) })
  return { s, id }
}

it('a save of one answer costs a lock and no more', async () => {
  const { s, id } = await filled()
  await s.answer(id, { note: 'warm' })
  const count = await statements(payload, async () => expect((await s.answer(id, { note: 'y' })).status).toBe(200))
  const costs = await caught(() => s.answer(id, { note: 'z' }))
  const pages = costs.reduce((sum, c) => sum + c.pages, 0)
  expect(count).toBeLessThanOrEqual(WAS.save + MORE.save)
  expect(pages, JSON.stringify(costs)).toBeLessThanOrEqual(PAGES)
})

it('sending costs at most one statement more', async () => {
  const [warm, { s, id }] = [await filled(), await filled()]
  await warm.s.post(`/applications/${warm.id}/send`, {})
  const count = await statements(payload, async () => expect((await s.post(`/applications/${id}/send`, {})).status).toBe(200))
  expect(count).toBeLessThanOrEqual(WAS.send + MORE.send)
})

// Keeping and counting happen at every key, on phones too.
it('500 keys in a full application form take less than 5 ms each', async () => {
  const tab = newTab()
  try {
    await tab.load((m) => <m.AnswersForm id="app-1" answers={{ ...ANSWERS, workExperience: 'x'.repeat(2000), studyGaps: 'x'.repeat(2000) } as never} />)
    const box = tab.box('note')
    let text = 'x'.repeat(1400)
    const start = performance.now()
    for (let i = 0; i < 500; i++) tab.enter(box, (text += 'y'))
    await wait(0)
    const ms = performance.now() - start
    expect(ms).toBeLessThan(2500)
  } finally {
    await tab.close()
  }
})
