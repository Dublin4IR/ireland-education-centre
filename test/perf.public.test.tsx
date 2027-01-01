import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { statSync } from 'node:fs'
import robots from '../src/app/robots'
import { getCourse, listCourses, getSitemapRows } from '../src/site/data'
import { go } from '../src/site/go'
import { search } from '../src/site/search'
import { uid } from './facts.helpers'
import { payloadInstance } from './helpers'

vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

// Page budgets are the measured number plus room for the other rows the shared test database holds; a full scan of
// 6,000 courses would read about 12,000. The one exception is a search for a word in every row (25,000 pages): it
// must rank all 6,000 matches, so database time (150 ms) is its budget. The index check below covers the rare word.
// The real calls, access rules included, over 51 universities and 6,000 courses (one university has 1,000, each with
// two intakes at one campus: the doc 06 worst case of 2,000 offerings for one filter), inside a transaction that is
// rolled back. Every statement is recorded, then measured on the same rows: pages read and database time.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  await payload.db.pool.query('TRUNCATE partners CASCADE') // universities that other files left change the query plans
})
afterAll(() => payload.destroy())
// Rolled-back seeds leave dead rows behind, which would count as pages in the next measurement.
beforeEach(() => payload.db.pool.query('VACUUM partners, campuses, courses, offerings, short_links'))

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

const BIG = uid()
const CAMPUS = uid()
const COURSE = uid()
const SEED = `
  INSERT INTO partners (id, name, slug, _status) SELECT CASE WHEN g = 1 THEN '${BIG}'::uuid ELSE gen_random_uuid() END, 'perf university ' || g, 'perf-' || g, 'published' FROM generate_series(1, 51) g;
  INSERT INTO campuses (id, partner_id, name, _status) SELECT CASE WHEN p.slug = 'perf-1' THEN '${CAMPUS}'::uuid ELSE gen_random_uuid() END, p.id, 'perf', 'published' FROM partners p WHERE p.slug LIKE 'perf-%';
  INSERT INTO courses (id, partner_id, title, slug, level, subject, official_url, _status, review_due)
    SELECT CASE WHEN p.slug = 'perf-1' AND g = 1 THEN '${COURSE}'::uuid ELSE gen_random_uuid() END, p.id,
      'Perf course ' || g || CASE WHEN g % 40 = 0 THEN ' paramedic' ELSE '' END, 'perf-' || g,
      (ARRAY['bachelor', 'master', 'diploma', 'short'])[1 + g % 4]::enum_courses_level, 'Subject ' || (g % 30), 'https://x.test.invalid/c', 'published', now() + interval '1 year'
    FROM partners p, generate_series(1, 1000) g WHERE p.slug = 'perf-1' OR (p.slug LIKE 'perf-%' AND g <= 100);
  INSERT INTO offerings (course_id, campus_id, intake_month, intake_year, _status)
    SELECT c.id, ca.id, m, 2027, 'published' FROM courses c JOIN campuses ca ON ca.partner_id = c.partner_id, (VALUES (1), (9)) v(m) WHERE c.slug LIKE 'perf-%';
  INSERT INTO short_links (slug, target_url, kind, course_id) VALUES ('perf-link', 'https://x.test.invalid', 'partner_course', '${COURSE}');
  INSERT INTO short_links (slug, target_url, kind) SELECT 'perf-s-' || g, 'https://x.test.invalid', 'essentials' FROM generate_series(1, 3000) g;
  INSERT INTO essentials (provider, category, _status) SELECT 'Swisscare ' || g, 'insurance', 'published' FROM generate_series(1, 100) g;
  ANALYZE essentials; ANALYZE partners; ANALYZE campuses; ANALYZE courses; ANALYZE offerings; ANALYZE short_links;`

// `uses`: index names the plans must show (each group: at least one of them). Without this a lost index can hide inside
// a generous page budget on a small table.
type Budget = { pages: number; ms: number; uses?: readonly (readonly string[])[] }
const measure = async (name: string, run: () => Promise<unknown>, { pages, ms, uses = [] }: Budget) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(SEED)
    let found: unknown
    const seen = await record(c, async () => void (found = await run()))
    // A budget over an empty answer proves nothing.
    const rows = (found as { courses?: unknown[] } | null)?.courses ?? found
    expect(Array.isArray(rows) ? rows.length : rows, `${name}: the call must find something`).toBeTruthy()
    let totalPages = 0
    let time = 0
    const plans: string[] = []
    const detail: string[] = []
    for (const { text, values } of seen) {
      const { Plan, 'Execution Time': took } = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0]
      totalPages += Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks']
      time += took
      plans.push(JSON.stringify(Plan))
      detail.push(`${Plan['Shared Hit Blocks'] + Plan['Shared Read Blocks']} pages ${took.toFixed(1)} ms: ${text.replace(/\s+/g, ' ').slice(0, 110)}`)
    }
    expect(totalPages, `${name}: pages\n${detail.join('\n')}`).toBeLessThanOrEqual(pages)
    expect(time, `${name}: database ms\n${detail.join('\n')}`).toBeLessThanOrEqual(ms)
    for (const names of uses) expect(plans.join(' '), `${name}: the plan must use one of ${names.join(', ')}\n${detail.join('\n')}`).toMatch(new RegExp(names.join('|')))
    return { plans, found }
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
}

const LIST = { level: undefined, partner: undefined, campus: undefined, page: 1 }
const cases = [
  ['course filter, all universities, one level', () => listCourses({ ...LIST, level: 'master' }), { pages: 1400, ms: 100 }],
  ['course filter by university and level', () => listCourses({ ...LIST, partner: 'perf-1', level: 'master' }), { pages: 1300, ms: 100, uses: [['partner_level_idx', 'courses_partner_idx']] }],
  ['course filter by campus with 2,000 offerings, university and level', () => listCourses({ ...LIST, partner: 'perf-1', campus: CAMPUS, level: 'master' }), { pages: 2900, ms: 100, uses: [['offerings_campus_idx']] }],
  ['a late page of the filter', () => listCourses({ ...LIST, page: 100 }), { pages: 2100, ms: 100 }],
  ['the page of one course', () => getCourse('perf-1', 'perf-1'), { pages: 200, ms: 100, uses: [['offerings_course_idx', 'course_campus_idx', 'course_campus_intakeYear_intakeMonth_idx']] }],
  ['the sitemap over 6,000 courses', () => getSitemapRows(), { pages: 1500, ms: 200 }],
] as const
it.each(cases)('%s', async (name, run, budget) => {
  await measure(name, run as () => Promise<unknown>, budget)
})

// Lists are whole, not cut at some number of rows (Payload cuts at `limit` even with pagination off).
it('the sitemap holds every one of the 6,000 courses', async () => {
  const { found } = await measure('sitemap', () => getSitemapRows(), { pages: 1500, ms: 200 })
  expect((found as { courses: string[] }).courses.length).toBeGreaterThanOrEqual(6000)
})
it('the campus filter finds all 250 master courses of the university with 2,000 offerings, on 13 pages', async () => {
  const { found } = await measure('campus filter', () => listCourses({ ...LIST, partner: 'perf-1', campus: CAMPUS, level: 'master' }), { pages: 2900, ms: 100, uses: [['offerings_campus_idx']] })
  expect((found as { pages: number }).pages).toBe(13)
})

it('search by a rare word uses the full-text index and stays within budget', async () => {
  const { plans } = await measure('search rare', async () => (await search(payload, 'paramedic')).hits, { pages: 1200, ms: 150 })
  expect(plans.join(' ')).toContain('courses_search_gin')
})
// D-322: there is no index for the providers, because the list is short. 100 of them, ten times what is planned.
it('search by the name of a Student Essentials provider stays within budget', async () => {
  await measure('search provider', async () => (await search(payload, 'swisscare')).hits, { pages: 200, ms: 50 })
})
// Level, college and city join at the time of the question: every course of a level or a college is looked at.
it.each(['perf masters', "bachelor's", 'perf university', 'it course', 'sub cou per uni mas dip sho bac pau xyz perf'])('search by the words of a level or a college stays within budget: %s', async (q) => {
  await measure(`search ${q}`, async () => (await search(payload, q), true), { pages: 25_000, ms: 150 })
})
// Nothing has these words, but every course has a word that begins like most of them, so each row is counted for each word.
it.each(['couq perq subq uniq masq dipq shoq bacq couqq perqq', 'zzqa zzqb zzqc zzqd zzqe zzqf zzqg zzqh zzqi zzqj', 'it zzqa zzqb zzqc zzqd zzqe zzqf zzqg zzqh zzqi', 'perf course zzqa', 'masters in ireland', 'a b c d e f g h i j k l m n o p q r s t u v w x y z 1 2 3 4 5 6 7 8 9 pe co su ma ba di sh un'])('search by words that nothing has, or not all, stays within budget: %s', async (q) => {
  await measure(`search ${q}`, async () => (await search(payload, q), true), { pages: 25_000, ms: 150 })
})
it('search by a word in many rows stays within budget', async () => {
  await measure('search common', async () => (await search(payload, 'course')).hits, { pages: 25_000, ms: 150 })
})

// Doc 06 section 10: the counted link answers in under 50 ms of database time (the lookup, the checks and the one update).
it('/go/<slug> stays within budget, uses the slug index, and counts the click', async () => {
  const { plans } = await measure(
    'go',
    () => go({ payload, routeParams: { slug: 'perf-link' }, headers: new Headers(), url: 'http://localhost/api/go/perf-link?from=/courses' } as never),
    { pages: 120, ms: 50, uses: [['short_links_slug_idx']] },
  )
  expect(plans.join(' ')).toContain('click_daily')
})

it('robots.txt asks the database nothing, and the site icon stays small', () => {
  const query = vi.spyOn(payload.db.pool, 'query')
  robots()
  expect(query).not.toHaveBeenCalled()
  query.mockRestore()
  expect(statSync('src/app/favicon.ico').size).toBeLessThan(15 * 1024)
})
