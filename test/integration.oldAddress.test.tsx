import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { moved } from '../src/site/data'
import { op, type Doc } from './facts.helpers'
import { payloadInstance } from './helpers'
import { CoursePage, CoursesPage, document, make, PartnerPage, word } from './public.helpers'
import { copies, cost, watch } from './route.helpers'

// C2: the address of a published college or course was changed. Its old address sends people to the new one, and gives
// nothing away about a college or course that is not on the site.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await payload.db.pool.query('TRUNCATE partners CASCADE')
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) _partners_v')
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) _courses_v')
  await payload.destroy()
})

const slug = (name = 's') => `${name}-${word()}`
const college = (address: string, draft = false) => make(payload, 'partners', { name: `Uni ${address}`, slug: address, website: 'https://u.test.invalid' }, draft)
const course = (partner: Doc, address: string, draft = false) => make(payload, 'courses', { partner: partner.id, title: `Course ${address}`, slug: address, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' }, draft)
const put = (collection: string, { id }: Doc, data: Record<string, unknown>) => op(payload, 'update', collection, { _status: 'published', ...data }, { id })
// What Next makes of the answer: 308 and where to, or 404. Next says both by throwing.
const ask = (run: () => Promise<unknown>) => run().then(() => '200', (e: { digest?: string }) => e.digest ?? String(e))
const openCollege = (address: string) => ask(() => document(PartnerPage, { params: { slug: address } }))
const openCourse = (partner: string, address: string) => ask(() => document(CoursePage, { params: { partner, course: address } }))
const to = (path: string) => `NEXT_REDIRECT;replace;${path};308;`
const NOT_FOUND = 'NEXT_HTTP_ERROR_FALLBACK;404'

describe('a renamed college', () => {
  it('its old addresses, and those of its courses, lead to the new ones in one step', async () => {
    const [a, b, c, k] = [slug('a'), slug('b'), slug('c'), slug('k')]
    const p = await college(a)
    await course(p, k)
    await put('partners', p, { slug: b })
    await put('partners', p, { slug: c })
    for (const old of [a, b]) {
      expect(await openCollege(old)).toBe(to(`/universities/${c}`))
      expect(await openCourse(old, k)).toBe(to(`/courses/${c}/${k}`))
    }
    expect(await openCollege(c)).toBe('200')
    expect(await openCourse(c, k)).toBe('200')
  })

  it('renamed and back: no loop, each address answers once', async () => {
    const [a, b] = [slug('a'), slug('b')]
    const p = await college(a)
    await put('partners', p, { slug: b })
    await put('partners', p, { slug: a })
    expect(await openCollege(a)).toBe('200')
    expect(await openCollege(b)).toBe(to(`/universities/${a}`))
  })

  it('an address that was only in a draft leads nowhere', async () => {
    const [a, b, never] = [slug('a'), slug('b'), slug('never')]
    const p = await college(a)
    await op(payload, 'update', 'partners', { slug: never, _status: 'draft' }, { id: p.id, draft: true })
    await put('partners', p, { slug: b })
    expect(await openCollege(never)).toBe(NOT_FOUND)
    expect(await openCollege(a)).toBe(to(`/universities/${b}`))
  })

  it('an address that was only published while archived leads nowhere', async () => {
    const [a, b] = [slug('a'), slug('b')]
    const p = await make(payload, 'partners', { name: 'Uni', slug: a, website: 'https://u.test.invalid', archivedAt: '2026-12-02T12:00:00.000Z' })
    await put('partners', p, { slug: b, archivedAt: null })
    expect(await openCollege(b)).toBe('200')
    expect(await openCollege(a)).toBe(NOT_FOUND)
  })

  it.each([['archived', { archivedAt: '2026-12-02T12:00:00.000Z' }], ['unpublished', { _status: 'draft' }]])('once it is %s, its old address and those of its courses say the same as an invented one', async (_, change) => {
    const [a, b, k] = [slug('a'), slug('b'), slug('k')]
    const p = await college(a)
    await course(p, k)
    await put('partners', p, { slug: b })
    await put('partners', p, change)
    for (const address of [a, b, slug('invented')]) {
      expect(await openCollege(address)).toBe(NOT_FOUND)
      expect(await openCourse(address, k)).toBe(NOT_FOUND)
    }
  })

  it('an old address leads on until another college is on the site with it, and the last one that was on the site with it counts', async () => {
    const [x, a2, b2] = [slug('x'), slug('a2'), slug('b2')]
    const a = await college(x)
    await put('partners', a, { slug: a2 })
    const b = await college(x, true)
    expect(await openCollege(x), 'only a draft has it').toBe(to(`/universities/${a2}`))
    await put('partners', b, {})
    expect(await openCollege(x)).toBe('200')
    await put('partners', b, { archivedAt: '2026-12-02T12:00:00.000Z' })
    expect(await openCollege(x), 'the last one that had it is archived').toBe(NOT_FOUND)
    await put('partners', b, { slug: b2, archivedAt: null })
    expect(await openCollege(x)).toBe(to(`/universities/${b2}`))
  })

  it('when another college takes its old address, the old links to its courses still lead to them', async () => {
    const [x, y, k, m, z] = [slug('x'), slug('y'), slug('k'), slug('m'), slug('z')]
    const a = await college(x)
    const c = await course(a, k)
    await course(a, m)
    await put('partners', a, { slug: y })
    const b = await college(x)
    expect(await openCollege(x)).toBe('200')
    expect(await openCourse(x, k)).toBe(to(`/courses/${y}/${k}`))
    const own = await course(b, k) // the new owner has a course with that address too: its page wins
    expect(await openCourse(x, k)).toBe('200')
    await put('courses', own, { slug: z })
    await put('courses', c, { duration: '1 year' }) // saved later, and still not the last one that had this address
    expect(await openCourse(x, k)).toBe(to(`/courses/${x}/${z}`))
    await put('courses', own, { archivedAt: '2026-12-02T12:00:00.000Z' })
    expect(await openCourse(x, k), 'the last one that had it is archived').toBe(NOT_FOUND)
    expect(await openCourse(x, m)).toBe(to(`/courses/${y}/${m}`))
  })

  it('an old link to its list of courses keeps the filter and leads to the new one', async () => {
    const [a, b] = [slug('a'), slug('b')]
    const p = await college(a)
    await course(p, slug('k'))
    await put('partners', p, { slug: b })
    const list = (searchParams: Record<string, string | string[]>) => ask(() => document(CoursesPage, { searchParams }))
    expect(await list({ partner: a, level: 'master' })).toBe(to(`/courses?partner=${b}&level=master`))
    expect(await list({ partner: a })).toBe(to(`/courses?partner=${b}`))
    for (const good of [{ partner: b }, { partner: slug('invented') }, { partner: [a, b] }, { partner: '//evil.test' }]) expect(await list(good), JSON.stringify(good)).toBe('200')
    await put('partners', p, { archivedAt: '2026-12-02T12:00:00.000Z' })
    expect(await list({ partner: a })).toBe('200')
  })
})

describe('a renamed course', () => {
  it('leads to its new address, also when its college was renamed too', async () => {
    const [a, b, k, l] = [slug('a'), slug('b'), slug('k'), slug('l')]
    const p = await college(a)
    const c = await course(p, k)
    await put('courses', c, { slug: l })
    expect(await openCourse(a, k)).toBe(to(`/courses/${a}/${l}`))
    await put('partners', p, { slug: b })
    for (const [partner, address] of [[a, k], [a, l], [b, k]]) expect(await openCourse(partner, address)).toBe(to(`/courses/${b}/${l}`))
    await put('courses', c, { slug: k }) // and back
    expect(await openCourse(b, k)).toBe('200')
    expect(await openCourse(b, l)).toBe(to(`/courses/${b}/${k}`))
  })

  it('the same course address at another college is not touched', async () => {
    const [a, b, k, l] = [slug('a'), slug('b'), slug('k'), slug('l')]
    const c = await course(await college(a), k)
    await college(b)
    await put('courses', c, { slug: l })
    expect(await openCourse(b, k)).toBe(NOT_FOUND)
  })

  it('archived, unpublished, only ever a draft, or taken by another course: nothing leads to it', async () => {
    const [a, k, l, d, never] = [slug('a'), slug('k'), slug('l'), slug('d'), slug('never')]
    const p = await college(a)
    const c = await course(p, k)
    await op(payload, 'update', 'courses', { slug: never, _status: 'draft' }, { id: c.id, draft: true })
    await put('courses', c, { slug: l })
    expect(await openCourse(a, never)).toBe(NOT_FOUND)
    await course(p, d, true)
    expect(await openCourse(a, d)).toBe(NOT_FOUND)
    const waiting = await course(p, k, true)
    expect(await openCourse(a, k), 'only a draft has its old address').toBe(to(`/courses/${a}/${l}`))
    await put('courses', c, { archivedAt: '2026-12-02T12:00:00.000Z' })
    expect(await openCourse(a, k)).toBe(NOT_FOUND)
    await put('courses', c, { archivedAt: null })
    await put('courses', c, { _status: 'draft' })
    expect(await openCourse(a, k)).toBe(NOT_FOUND)
    await put('courses', c, {})
    expect(await openCourse(a, k)).toBe(to(`/courses/${a}/${l}`))
    await put('courses', waiting, {})
    expect(await openCourse(a, k)).toBe('200')
  })
})

it('hostile addresses are not looked up at all', async () => {
  for (const bad of ["a' OR 1=1 --", '../admin', '//evil.test', 'A', 'a\0', 'x'.repeat(101), '%2e%2e', 'https:', '']) {
    const { result, queries } = await watch(payload, async () => [await openCollege(bad), await openCourse(bad, bad)])
    expect(result, bad).toEqual([NOT_FOUND, NOT_FOUND])
    expect(queries.filter((q) => q.text.includes('_partners_v')), bad).toEqual([])
  }
})

// Robots ask for thousands of wrong addresses, and every version is kept for ever. 20,000 versions of colleges and of courses:
// reading either table whole would be over 500 pages.
it('a wrong address costs a handful of pages however long the history is, and an old one no more than its own history', async () => {
  const [a, b, k, l] = [slug('a'), slug('b'), slug('k'), slug('l')]
  const p = await college(a)
  const c = await course(p, k)
  await put('partners', p, { slug: b })
  await put('courses', c, { slug: l })
  for (const [table, owner] of [['_partners_v', p], ['_courses_v', c]] as const) {
    const [{ id }] = (await payload.db.pool.query(`SELECT id FROM ${table} WHERE parent_id = $1 LIMIT 1`, [owner.id])).rows
    await copies(payload, table, id, 20_000, { version_slug: `'many-' || n` })
    await payload.db.pool.query(`VACUUM (FULL, ANALYZE) ${table}`)
  }
  // Rows that other tests made and deleted in this database count as pages too: without this the same lookup read 16 to 58.
  for (const table of ['partners', 'courses']) await payload.db.pool.query(`VACUUM (FULL, ANALYZE) ${table}`)
  const pages = async (...address: [string, string?]) => {
    const { result, queries } = await watch(payload, () => moved(...address))
    const got = await cost(payload, queries)
    expect(got.scans.filter((t) => t.endsWith('_v')), JSON.stringify(got)).toEqual([])
    return { result, pages: got.pages, queries: got.queries.length }
  }
  const costs = { college: await pages('invented'), collegeOfCourse: await pages('invented', k), course: await pages(b, 'invented'), oldCollege: await pages(a), oldCourse: await pages(a, k) }
  console.log('old addresses:', JSON.stringify(costs))
  expect([costs.college.result, costs.collegeOfCourse.result, costs.course.result]).toEqual([null, null, null])
  expect(costs.oldCollege.result).toBe(`/universities/${b}`)
  expect(costs.oldCourse.result).toBe(`/courses/${b}/${l}`)
  for (const wrong of [costs.college, costs.collegeOfCourse, costs.course]) {
    expect(wrong.queries).toBe(2) // the version number of the site, and who had the address
    expect(wrong.pages).toBeLessThanOrEqual(10)
  }
  expect(costs.oldCourse.pages).toBeLessThanOrEqual(50)
}, 60_000)
