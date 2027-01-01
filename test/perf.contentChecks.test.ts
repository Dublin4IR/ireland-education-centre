import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { makeRow, op, publish } from './facts.helpers'
import { payloadInstance } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// The extra statements of the content checks (src/facts/college.ts, refuseDelete.ts), found by their words, and the pages each reads
// among 4,000 courses, 40 campuses and 8,000 intakes, all with a version.
// Not named 'perf', as the rows of perf.facts.test.ts are: the planner would remember that name and lay out the rows there another way.
let payload: Payload
let editor: Awaited<ReturnType<typeof staffBrowser>>
let intake: Record<string, unknown> & { id: string }
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  const sql = (text: string) => payload.db.pool.query(text)
  await sql('TRUNCATE partners CASCADE')
  await sql(`
    INSERT INTO partners (name, slug, _status) SELECT 'checks', 'checks-' || g, 'published' FROM generate_series(1, 40) g;
    INSERT INTO _partners_v (parent_id, version_name, version__status, latest) SELECT id, name, 'published', true FROM partners;
    INSERT INTO campuses (partner_id, name, _status) SELECT id, 'checks', 'published' FROM partners;
    INSERT INTO _campuses_v (parent_id, version_partner_id, version_name, version__status, latest) SELECT id, partner_id, name, 'published', true FROM campuses;
    INSERT INTO courses (partner_id, title, slug, _status) SELECT p.id, 'checks', 'checks-' || g, 'published' FROM partners p, generate_series(1, 100) g;
    INSERT INTO _courses_v (parent_id, version_partner_id, version_title, version_slug, version__status, latest) SELECT id, partner_id, title, slug, 'published', true FROM courses;
    INSERT INTO offerings (course_id, campus_id, intake_month, intake_year, created_at, _status) SELECT c.id, k.id, m, 2027, now() - random() * interval '300 days', 'published' FROM courses c JOIN campuses k USING (partner_id), (VALUES (1), (9)) v(m);
    INSERT INTO _offerings_v (parent_id, version_course_id, version_campus_id, version_intake_month, version_intake_year, version_created_at, version__status, latest) SELECT id, course_id, campus_id, intake_month, intake_year, created_at, 'published', true FROM offerings;`)
  editor = await staffBrowser(payload, 'editor')
  intake = (await publish(payload, 'offerings')) as typeof intake
})
beforeEach(async () => {
  await payload.db.pool.query('VACUUM ANALYZE partners, campuses, courses, offerings, _campuses_v, _courses_v, _offerings_v, _partners_v')
})
afterAll(async () => {
  await payload.db.pool.query('TRUNCATE partners CASCADE')
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) partners, campuses, courses, offerings, _partners_v, _campuses_v, _courses_v, _offerings_v, media')
  await payload.destroy()
})

type Sql = { text: string; values: unknown[] }
const sentBy = async (run: () => Promise<unknown>) => {
  const { prototype } = (payload.db.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
  const real = prototype.query
  const all: Sql[] = []
  prototype.query = function (...args) {
    const [q, values] = args as [Sql | string, unknown[]]
    all.push(typeof q === 'string' ? { text: q, values } : { text: q.text, values: q.values ?? values })
    return real.apply(this, args)
  }
  try {
    await run()
  } finally {
    prototype.query = real
  }
  return all
}
const pages = async (all: Sql[]) => {
  let sum = 0
  for (const { text, values } of all) {
    const plan = (await payload.db.pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0].Plan
    sum += plan['Shared Hit Blocks'] + plan['Shared Read Blocks']
  }
  return sum
}
const OURS = /FOR SHARE|AS mixed|AS value|IS DISTINCT FROM/

it.each([
  ['an intake', 3, 60, () => editor.send('PATCH', `/offerings/${intake.id}`, { feeNonEuCents: 5 })],
  ['a course', 2, 25, () => editor.send('PATCH', `/courses/${intake.course}`, { subject: 'x' })],
  ['a campus', 2, 25, () => editor.send('PATCH', `/campuses/${intake.campus}`, { city: 'x' })],
])('saving %s adds %i statements that read at most %i pages', async (_, count, budget, save) => {
  let status = 0
  const ours = (await sentBy(async () => (status = (await save()).status))).filter(({ text }) => OURS.test(text))
  expect(status).toBe(200)
  expect(ours.length).toBe(count)
  expect(await pages(ours)).toBeLessThanOrEqual(budget)
})

it('a choice list of 20 courses reads the names of their colleges in one go', async () => {
  let rows: { label: string }[] = []
  const all = await sentBy(async () => (rows = (await editor.send('GET', '/courses?depth=0&draft=true&limit=20&select[label]=true')).body.docs))
  expect(rows).toHaveLength(20)
  for (const { label } of rows) expect(label).toContain(', ')
  expect(all.filter(({ text }) => /from "_partners_v"/i.test(text)).length).toBe(1)
})

// The list as an Editor opens it, among 8,000 intakes: the intakes, their courses twice (the title, then the college) and the colleges.
// Each intake has its own time, so the newest 20 belong to courses all over the table. Measured on 1 Jan 2027 with 40 sets of rows: 69 to
// 97 pages. At most: 20 courses, each 2 pages of the index and 1 of the table, in two statements, and the colleges.
it('a list of 20 intakes reads the names of their courses and colleges in three goes, the same as for one intake', async () => {
  const list = async (limit: number) => {
    let rows: { label: string }[] = []
    const all = await sentBy(async () => (rows = (await editor.send('GET', `/offerings?depth=0&draft=true&limit=${limit}&select[label]=true&select[feeNonEuCents]=true&select[_status]=true`)).body.docs))
    expect(rows).toHaveLength(limit)
    for (const { label } of rows) expect(label).toMatch(/^.+, .+, (January|September) 2027$/)
    return all.filter(({ text }) => /^select/i.test(text))
  }
  const [one, twenty] = [await list(1), await list(20)]
  const names = twenty.filter(({ text }) => /from "_(courses|partners)_v"/i.test(text) && !/_offerings_v/.test(text))
  expect(names.length).toBe(3)
  expect(twenty.length).toBe(one.length)
  expect(await pages(names)).toBeLessThanOrEqual(125)
})

it('refusing to delete a picture in use, and letting an unused one go, reads at most 30 pages', async () => {
  const media = async () => (await payload.db.pool.query("INSERT INTO media (alt, filename) VALUES ('x', gen_random_uuid()) RETURNING id")).rows[0].id as string
  const used = await media()
  await op(payload, 'create', 'partners', { ...(await makeRow(payload, 'partners')), logo: used }, { draft: true })
  const all = await sentBy(async () => expect(op(payload, 'delete', 'media', {}, { id: await media() })).resolves.toBeTruthy())
  const checks = all.filter(({ text }) => /^select/i.test(text) && /partners/.test(text) && /logo/.test(text))
  expect(checks.length).toBe(2) // the rows, then the newest versions
  expect(await pages(checks)).toBeLessThanOrEqual(30)
  await expect(op(payload, 'delete', 'media', {}, { id: used })).rejects.toThrow(/Still used/)
})

it('a delete locks the row and then asks whether it was on the site: 4 pages for a lock, 30 to look, among 20,000 versions. "Unpublish" sends no more statements than an ordinary save, and finds the newest of 200 versions in 20 pages', async () => {
  const sql = (text: string) => payload.db.pool.query(text)
  await sql(`INSERT INTO essentials (category, provider, _status) SELECT 'loans', 'checks', 'published' FROM generate_series(1, 100)`)
  await sql(`INSERT INTO _essentials_v (parent_id, version_category, version_provider, version__status, latest) SELECT id, 'loans', 'checks', 'published', false FROM essentials, generate_series(1, 200) WHERE provider = 'checks'`)
  try {
    await sql('VACUUM ANALYZE essentials, _essentials_v')
    const link = await op(payload, 'create', 'short-links', { slug: `checks-${crypto.randomUUID()}`, targetUrl: 'https://c.test.invalid', kind: 'essentials' })
    const draft = await op(payload, 'create', 'essentials', await makeRow(payload, 'essentials'), { draft: true })
    for (const [slug, id] of [['essentials', draft.id], ['short-links', link.id]]) {
      const ours = (await sentBy(() => op(payload, 'delete', slug, {}, { id }))).filter(({ text, values }) => / FOR UPDATE$/.test(text) || (/^select count/i.test(text) && /_essentials_v/.test(text) && values.includes('published')))
      expect(ours.length, slug).toBe(slug === 'short-links' ? 3 : 2) // a link has two rules, and each locks the row
      const look = ours.splice(1, 1)
      for (const lock of ours) expect(await pages([lock]), slug).toBeLessThanOrEqual(4)
      expect(await pages(look), slug).toBeLessThanOrEqual(30)
    }
    const { id } = (await payload.find({ collection: 'essentials', where: { provider: { equals: 'checks' } }, limit: 1 })).docs[0]
    await sql(`UPDATE essentials SET source_url = 'https://c.test.invalid', checked_on = now() WHERE id = '${id}'; UPDATE _essentials_v SET version_source_url = 'https://c.test.invalid', version_checked_on = now() WHERE parent_id = '${id}'`)
    const unpublish = async (data: object) => {
      await sql(`UPDATE essentials SET _status = 'published' WHERE id = '${id}'`)
      return sentBy(async () => expect((await editor.send('PATCH', `/essentials/${id}`, data)).status).toBe(200))
    }
    const ordinary = await unpublish({ _status: 'draft', provider: 'checks' }) // with a second field it is an ordinary save
    const ours = await unpublish({ _status: 'draft' })
    expect(ours.length).toBeLessThanOrEqual(ordinary.length)
    for (const read of ours.filter(({ text }) => /^select/i.test(text) && /_essentials_v/.test(text))) expect(await pages([read])).toBeLessThanOrEqual(20)
  } finally {
    await sql(`DELETE FROM _essentials_v WHERE version_provider = 'checks'; DELETE FROM essentials WHERE provider = 'checks'`)
    await sql('VACUUM (FULL, ANALYZE) essentials, _essentials_v')
  }
})
