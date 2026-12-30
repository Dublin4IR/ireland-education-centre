import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { htmlOf, studentBrowser } from './accountPages.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))

// Budgets in 8 kB pages for everything a page asks the database, the sign-in check included, on about five years of use
// (doc 07 section 10). The rows are in temporary copies that hide the real tables, so every query of the page is sent
// to the one connection that has them, and each is run again with EXPLAIN.
let payload: Payload
let student: Awaited<ReturnType<typeof studentBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  student = await studentBrowser(payload)
  await newStaff(payload, 'adviser')
})
afterAll(() => payload.destroy())

const TABLES = ['accounts', 'accounts_sessions', 'applications', 'application_events', 'messages', 'consultation_slots']
type Client = { query: (...args: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; release: () => void }

it('the overview, one application and the messages stay within their budgets', async () => {
  const c = (await payload.db.pool.connect()) as unknown as Client
  let proto = Object.getPrototypeOf(c)
  while (!Object.hasOwn(proto, 'query')) proto = Object.getPrototypeOf(proto)
  const real = proto.query as Client['query']
  try {
    await c.query('BEGIN')
    for (const t of TABLES) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL) ON COMMIT DROP`)
    await c.query(`INSERT INTO accounts SELECT * FROM public.accounts WHERE id = $1`, [student.id])
    await c.query(`INSERT INTO accounts_sessions SELECT * FROM public.accounts_sessions WHERE _parent_id = $1`, [student.id])
    await c.query(`INSERT INTO accounts (kind, name, email, _verified) SELECT 'student', 'p', 'perf-' || g || '@test.invalid', true FROM generate_series(1, 5000) g`)
    // 9,000 applications with 2 kB of answers each; the student has 10, 3 of them open.
    await c.query(`
      INSERT INTO applications (status, student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, answers, submitted_at, closed_at, outcome, created_at)
      SELECT 'offer', CASE WHEN g % 900 = 0 THEN '${student.id}'::uuid ELSE (SELECT id FROM accounts WHERE email = 'perf-' || (g % 5000 + 1) || '@test.invalid') END,
        'Perf', 'perf@test.invalid', 'P', 'C', 'C', 9, 2027, jsonb_build_object('note', (SELECT string_agg(md5(g::text || i), '') FROM generate_series(1, 64) i)), now(),
        CASE WHEN g > 2700 THEN now() END, CASE WHEN g > 2700 THEN 'other'::enum_applications_outcome END, now() - g * interval '1 minute' FROM generate_series(1, 9000) g`)
    await c.query(`INSERT INTO application_events (application_id, from_status, to_status, by_user_id) SELECT id, 'a', 'b', (SELECT id FROM users LIMIT 1) FROM applications, generate_series(1, 8)`)
    // 30 messages for each student, and 3,000 for this one.
    await c.query(`
      INSERT INTO messages (student_id, sender_account_id, body, created_at)
      SELECT a.id, CASE WHEN m % 2 = 0 THEN a.id END, repeat('x', 300), now() - (m * 5000 + a.n) * interval '15 minutes'
      FROM (SELECT id, row_number() OVER () AS n FROM accounts) a, LATERAL generate_series(0, CASE WHEN a.id = '${student.id}' THEN 2999 ELSE 29 END) m`)
    await c.query(`
      INSERT INTO consultation_slots (adviser_id, starts_at, meet_link, booked_by_id)
      SELECT u.id, now() + (81 - g) * interval '1 hour', 'https://meet.google.com/abc-defg-hij', CASE WHEN g % 2 = 0 THEN (SELECT id FROM accounts WHERE email = 'perf-' || (1 + g % 5000) || '@test.invalid') END
      FROM (SELECT gen_random_uuid() AS id FROM generate_series(1, 5)) u, generate_series(1, 10000) g`)
    await c.query(`UPDATE consultation_slots SET booked_by_id = '${student.id}' WHERE id = (SELECT id FROM consultation_slots WHERE starts_at > now() + interval '10 hours' LIMIT 1)`)
    for (const t of TABLES) await c.query(`ANALYZE ${t}`)
    const [{ id: one }] = (await c.query(`SELECT id FROM applications WHERE student_id = $1 AND closed_at IS NULL LIMIT 1`, [student.id])).rows

    const caught: { text: string; values?: unknown[] }[] = []
    const visit = async (path: string, who: Parameters<typeof htmlOf>[0] = student) => {
      caught.length = 0
      const spy = vi.spyOn(proto, 'query').mockImplementation(function (...args: unknown[]) {
        const [q, values] = args as [{ text: string; values?: unknown[] } | string, unknown]
        caught.push({ text: typeof q === 'string' ? q : q.text, values: Array.isArray(values) ? values : typeof q === 'string' ? undefined : q.values })
        return real.apply(c, args)
      })
      const page = await htmlOf(who, path).finally(() => spy.mockRestore())
      const each: { pages: number; text: string }[] = []
      for (const { text, values } of caught) {
        expect(text, 'a page only reads').toMatch(/^\s*(select|with)/i)
        const plan = ((await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'] as { Plan: Record<string, number> }[])[0].Plan
        each.push({ pages: ['Shared Hit Blocks', 'Shared Read Blocks', 'Local Hit Blocks', 'Local Read Blocks'].reduce((sum, key) => sum + plan[key], 0), text: text.slice(0, 80) })
      }
      return { page, each, pages: each.reduce((sum, e) => sum + e.pages, 0) }
    }
    const cases: [string, number, number, RegExp][] = [
      // Measured: 25, 100 and 11 pages.
      // address, pages at most, queries at most besides the shell's, proof that the rows were there
      ['/account', 60, 6, /See or cancel it.*Open applications.*(offer|Offer).*25 or more unread/s],
      [`/account/applications/${one}`, 200, 6, /Steps(.*<time){8}/s],
      ['/account/messages', 60, 3, /Older messages/],
    ]
    // The menu asks who is here too (the sign-in check, once more here; once in real life: React's `cache` keeps it for the
    // request), so each count below has one more than the page itself needs.
    // The menu and footer: the site's version twice (once in real life: React keeps it for the request), the settings
    // and the list of legal pages (both from the site's cache in real life). Counted apart from what each page asks.
    const shell = await visit('/account/forgot-password', new Browser())
    expect(shell.each.length, JSON.stringify(shell.each)).toBeLessThanOrEqual(4)
    expect(shell.pages, JSON.stringify(shell.each)).toBeLessThanOrEqual(20)
    const measured: Omit<Awaited<ReturnType<typeof visit>>, 'page'>[] = []
    for (const [path, , , proof] of cases) {
      const { page, ...got } = await visit(path)
      expect(page, path).toMatch(proof)
      measured.push(got)
    }
    cases.forEach(([path, pages, queries], i) => {
      expect(measured[i].pages, `${path}: ${JSON.stringify(measured[i])}`).toBeLessThanOrEqual(pages)
      expect(measured[i].each.length - shell.each.length, `${path}: ${JSON.stringify(measured[i])}`).toBeLessThanOrEqual(queries)
    })
  } finally {
    vi.restoreAllMocks()
    await c.query('ROLLBACK')
    c.release()
  }
})

// The page id the server compares is read from a header: no query of its own, for the right student or the wrong one.
it('the student id a page sends costs the server no query', async () => {
  const c = (await payload.db.pool.connect()) as unknown as Client
  let proto = Object.getPrototypeOf(c)
  while (!Object.hasOwn(proto, 'query')) proto = Object.getPrototypeOf(proto)
  c.release()
  const real = proto.query as Client['query']
  const used = async (more: Record<string, string>) => {
    let n = 0
    const spy = vi.spyOn(proto, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
      n++
      return real.apply(this, args as never)
    })
    try {
      const res = await student.fetch('POST', '/messages/read', JSON.stringify({ upTo: '00000000-0000-0000-0000-000000000000' }), more)
      return { n, status: res.status }
    } finally {
      spy.mockRestore()
    }
  }
  const without = await used({})
  const right = await used({ 'x-iec-student': student.id })
  expect(right.n).toBe(without.n)
  const wrong = await used({ 'x-iec-student': '00000000-0000-0000-0000-000000000000' })
  expect(wrong.status).toBe(403)
  expect(wrong.n).toBeLessThanOrEqual(without.n)
})
