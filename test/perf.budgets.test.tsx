import { appendFileSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import QuotePage from '../src/app/(frontend)/(site)/corporate/quote/page'
import NotifyPage from '../src/app/(frontend)/(site)/notify/[pillar]/page'
import { overdueFacts } from '../src/jobs/overdueFacts'
import { payloadInstance } from './helpers'
import { document, LegalPage, PillarPage, routes, seed, seedMore, withSettings, type Seed } from './public.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

// M5 performance budgets for Part A (doc 06 section 10, doc 08 M5). One test for every page type and for the weekly
// overdue list, which the other perf tests do not cover:
//   - course filter, search, /go/ redirect: test/perf.public.test.tsx (100 ms, 150 ms, 50 ms)
//   - overdue list: here (100 ms, review date index), and the 2 s wall clock in perf.jobs.test.ts
//   - every public page: here. The brief for new pages is 100 ms of database time and a count of pages read.
//   - home and course pages "under 2.5 s Largest Contentful Paint on a mid-range phone on 4G" (T1-01): NOT measurable
//     here. It needs a real browser on a throttled network and the designs. This file keeps its database share small.
// Method as in perf.public.test.tsx: the real page, access rules included, over 51 universities and 6,000 courses,
// inside a transaction that is rolled back; every statement is recorded, then measured on the same rows.
let payload: Payload
let s: Seed
let more: Awaited<ReturnType<typeof seedMore>>
let restore: () => Promise<void>
const startedAt = new Date()
beforeAll(async () => {
  payload = await payloadInstance()
  await payload.db.pool.query('TRUNCATE partners CASCADE') // universities that other files left change the query plans: 170 of them add 300 pages to /courses
  restore = await withSettings(payload)
  s = await seed(payload)
  more = await seedMore(payload)
})
afterAll(async () => {
  // The cost calculator reads every cost figure: take away the ones seedMore added in this file's run too.
  await payload.db.pool.query('DELETE FROM _cost_figures_v WHERE parent_id IN (SELECT id FROM cost_figures WHERE created_at >= $1)', [startedAt])
  await payload.db.pool.query('DELETE FROM cost_figures WHERE created_at >= $1', [startedAt])
  // The menu footer lists every legal page and perf.account.test.tsx budgets that list, so take the one this file added away.
  await payload.db.pool.query('DELETE FROM _pages_v WHERE parent_id IN (SELECT id FROM pages WHERE slug = $1)', [more.legal])
  await payload.db.pool.query('DELETE FROM pages WHERE slug = $1', [more.legal])
  await restore()
  await payload.destroy()
})
// Rolled-back seeds leave dead rows behind, which would count as pages in the next measurement.
beforeEach(() => payload.db.pool.query('VACUUM partners, campuses, courses, offerings, scholarships'))

type Sql = { text: string; values: unknown[] }
type Client = { query: (...args: never[]) => unknown }
const record = async (client: Client, run: () => Promise<unknown>): Promise<Sql[]> => {
  const { pool } = payload.db
  const real = pool.query
  const seen: Sql[] = []
  pool.query = ((q: { text: string }, values: unknown[]) => {
    seen.push({ text: q.text, values })
    return Reflect.apply(client.query, client, [q, values])
  }) as typeof pool.query
  try {
    await run()
  } finally {
    pool.query = real
  }
  return seen
}

// /scholarships reads about 3 pages for each one it lists, and many test files leave theirs behind: here it lists these 25 only.
// The same for a logo on /universities: here 10 have one, as many as IEC has partners.
const SEED = `
  UPDATE partners SET logo_id = NULL;
  INSERT INTO partners (id, name, slug, _status) SELECT gen_random_uuid(), 'perf university ' || g, 'perf-' || g, 'published' FROM generate_series(1, 51) g;
  INSERT INTO media (id, alt, filename, url, mime_type) SELECT gen_random_uuid(), 'perf logo ' || g, 'perf-' || g || '.png', '/api/media/file/perf-' || g || '.png', 'image/png' FROM generate_series(1, 10) g;
  UPDATE partners p SET logo_id = m.id, logo_permission_on = now() FROM media m WHERE m.filename = p.slug || '.png' AND p.slug LIKE 'perf-%';
  INSERT INTO campuses (partner_id, name, _status) SELECT p.id, 'perf', 'published' FROM partners p WHERE p.slug LIKE 'perf-%';
  INSERT INTO courses (partner_id, title, slug, level, subject, _status, review_due)
    SELECT p.id, 'Perf course ' || g, 'perf-' || g, (ARRAY['bachelor', 'master', 'diploma', 'short'])[1 + g % 4]::enum_courses_level, 'Subject ' || (g % 30), 'published',
      CASE WHEN g % 3 = 0 THEN now() - (g || ' hours')::interval ELSE now() + interval '1 year' END
    FROM partners p, generate_series(1, 1000) g WHERE p.slug = 'perf-1' OR (p.slug LIKE 'perf-%' AND g <= 100);
  INSERT INTO offerings (course_id, campus_id, intake_month, intake_year, _status)
    SELECT c.id, ca.id, m, 2027, 'published' FROM courses c JOIN campuses ca ON ca.partner_id = c.partner_id, (VALUES (1), (9)) v(m) WHERE c.slug LIKE 'perf-%';
  UPDATE scholarships SET _status = 'draft';
  INSERT INTO scholarships (partner_id, title, giver, source_url, checked_on, _status)
    SELECT p.id, 'Perf award ' || p.slug, 'partner', 'https://s.test.invalid', now(), 'published' FROM partners p WHERE p.slug LIKE 'perf-%' ORDER BY p.slug LIMIT 25;
  ANALYZE partners; ANALYZE campuses; ANALYZE courses; ANALYZE offerings; ANALYZE scholarships;`

// `scan`: why this call may read all of `courses` or `offerings`. Without it, any Seq Scan of either table fails the test,
// because on this seed a full scan reads only 164 and 205 pages, which hides inside most page budgets below.
// `counts`: the page counts the visit for an hourly limit (src/db/formRate.ts), the one write a page may send.
type Budget = { pages: number; ms: number; scan?: string; counts?: boolean }
const seqScans = (plan: { 'Node Type'?: string; 'Relation Name'?: string; Plans?: unknown[] }): string[] => [
  ...(plan['Node Type'] === 'Seq Scan' && ['courses', 'offerings'].includes(plan['Relation Name'] ?? '') ? [plan['Relation Name']!] : []),
  ...(plan.Plans ?? []).flatMap((p) => seqScans(p as typeof plan)),
]
// Runs `run` over the seed and checks pages read, database time and full scans, summed over every statement it sent.
const measure = async (name: string, run: () => Promise<unknown>, { pages, ms, scan, counts }: Budget) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(SEED)
    const seen = await record(c, run)
    expect(seen.length, `${name}: it must read something`).toBeGreaterThan(0)
    let totalPages = 0
    let time = 0
    const plans: string[] = []
    const detail: string[] = []
    for (const { text, values } of seen) {
      // A page only reads. EXPLAIN ANALYZE runs the statement, so anything else would change the data.
      if (!(counts && /^\s*INSERT INTO form_rate \(/.test(text))) expect(text, `${name}: a page sent a statement that is not a read`).toMatch(/^\s*(select|with)\b/i)
      const { Plan, 'Execution Time': took } = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0]
      totalPages += Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks']
      time += took
      plans.push(JSON.stringify(Plan))
      if (!scan) expect(seqScans(Plan), `${name}: a full scan of a big table\n${text.replace(/\s+/g, ' ').slice(0, 200)}`).toEqual([])
      detail.push(`${Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks']} pages ${took.toFixed(1)} ms: ${text.replace(/\s+/g, ' ').slice(0, 100)}`)
    }
    if (process.env.PERF_REPORT) appendFileSync(process.env.PERF_REPORT, `${name}: ${totalPages} pages ${time.toFixed(1)} ms\n`)
    expect(time, `${name}: database ms\n${detail.join('\n')}`).toBeLessThanOrEqual(ms)
    expect(totalPages, `${name}: pages\n${detail.join('\n')}`).toBeLessThanOrEqual(pages)
    return { seen, plans }
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
}

// Page budgets are 2 to 4 times what each page read in a full run on a freshly migrated database (home 35 pages, university
// page 103, essentials 14, overdue list 199; the course filter 1,130, near the 1,170 in perf.public.test.tsx), a little more for the
// smallest pages, which read about 10. A page that scanned the 6,000 courses would read about 12,000 (164 for one scan of
// courses, 205 of offerings on this seed: those are caught by the plan check in `measure`, not by these numbers).
// The test database keeps the rows of every other test, and the menu and footer list every legal page and every
// university, so each test file takes away what it adds. Database time is the brief's 100 ms for every page.
const MS = 100
it('the plan check fires: a plain read of all courses is a full scan and fails the test', async () => {
  const all = () => payload.db.pool.query({ text: 'SELECT * FROM courses', values: [] } as never)
  await expect(measure('scan canary', all, { pages: 100_000, ms: 100_000 })).rejects.toThrow(/a full scan of a big table/)
  await measure('scan canary, allowed', all, { pages: 100_000, ms: 100_000, scan: 'the canary reads everything on purpose' }) // and an exempt call passes
})

it.each([
  ['/', 170],
  ['/universities', 80],
  ['/courses', 1400],
  ['/scholarships', 90],
  ['/essentials', 250],
  ['/visa', 40],
  ['/guide', 40],
  ['/calculator', 40],
  ['/pillars/1', 40],
  ['/search', 30],
] as const)('the page %s reads at most the pages it should and takes under 100 ms of database time', async (path, pages) => {
  const route = routes(s).find(([p]) => p === path)
  expect(route, `${path} is a public route`).toBeTruthy()
  const [, Page, props] = route!
  // The course list is the filter: it may scan courses, as the same call in perf.public.test.tsx may (a filter by level only).
  let page = ''
  await measure(path, async () => (page = await document(Page, props)), { pages, ms: MS, ...(path === '/courses' ? { scan: 'the filter by level reads courses by their level, which is not selective enough for an index' } : {}) })
  if (path === '/universities') expect(page.match(/<img[^>]+\/api\/media\/file\/perf-/g), 'the logos are on the page that was measured').toHaveLength(10)
})

it('the page of one university, one course, a legal page, a pillar page, search results and the two lead forms', async () => {
  const pick = (prefix: string) => routes(s).find(([p]) => p.startsWith(prefix) && !p.includes('?'))!
  const [, PartnerPage, partnerProps] = pick('/universities/')
  const [, CoursePage, courseProps] = pick('/courses/')
  const [, SearchPage] = routes(s).find(([p]) => p === '/search')!
  const cases: [string, () => Promise<unknown>, number][] = [
    ['university page', () => document(PartnerPage, partnerProps), 370],
    ['course page', () => document(CoursePage, courseProps), 270],
    ['legal page', () => document(LegalPage, { params: { slug: more.legal } }), 40],
    ['pillar page', () => document(PillarPage, { params: { n: '3' } }), 40],
    ['search results', () => document(SearchPage, { searchParams: { q: s.live.course } }), 150],
    ['quote form', () => document(QuotePage, { searchParams: {} }), 70],
    ['notify-me form', () => document(NotifyPage, { params: { pillar: '2' }, searchParams: {} }), 70],
  ]
  for (const [name, run, pages] of cases) await measure(name, run, { pages, ms: MS, counts: name === 'search results' })
})

// Doc 06 section 10: "Overdue list and weekly email: one query on the reviewDue index; under 100 ms". One query per
// kind of fact (each has its own table), so the number of statements is the number of fact collections with a review
// date, and each must use that table's review date index. Measured 612 pages on 1 Jan 2027, with the look at each row's college (archived or not). The page budget is the measured number with room.
it('the overdue list uses the review date index, and all its queries together take under 100 ms', async () => {
  const withDate = payload.config.collections.filter((c) => c.flattenedFields.some((f) => f.name === 'reviewDue')).length
  const { seen, plans } = await measure('overdue list', async () => {
    const { total } = await overdueFacts(payload)
    expect(total, 'the list must find overdue rows').toBeGreaterThan(1000)
  }, { pages: 680, ms: 100, scan: 'the overdue list reads a third of all courses, so a scan is the right plan' })
  // payload.find sends a count and a list for each kind; the list is the one that sorts, and it sorts on the date.
  const lists = seen.filter((q) => /order by/i.test(q.text) && /review_due/i.test(q.text))
  expect(lists.length, 'one sorted list per kind of fact').toBeGreaterThanOrEqual(withDate)
  expect(plans.join(' ')).toMatch(/courses_review_due_idx/)
})
