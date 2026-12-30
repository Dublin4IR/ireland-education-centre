import config from '@payload-config'
import { handleEndpoints, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import spec from '../openapi.json'
import { search } from '../src/site/search'
import { makeRow, op, publish, rich } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { document, routes, seed, seedMore, withSettings, word, LegalPage, type Seed } from './public.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

let payload: Payload
let s: Seed
let restore: () => Promise<void>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  s = await seed(payload)
})
afterEach(() => void vi.unstubAllEnvs())
afterAll(async () => {
  await restore()
  await payload.destroy()
})

const visit = async (path: string, headers: Record<string, string> = {}) => {
  const res = await handleEndpoints({ config, request: new Request(`http://localhost:3000/api${path}`, { headers }) })
  return { status: res.status, location: res.headers.get('location'), cookie: res.headers.get('set-cookie'), text: await res.text(), headers: res.headers }
}
const clicks = async (id: string): Promise<{ page_path: string; count: number }[]> =>
  (await payload.db.pool.query('SELECT page_path, count FROM click_daily WHERE short_link_id = $1 ORDER BY page_path', [id])).rows
const link = (data: Record<string, unknown> = {}) =>
  op(payload, 'create', 'short-links', { slug: `go-${word()}`, targetUrl: 'https://uni.test.invalid/course?id=7', kind: 'partner_course', urlTag: 'utm_source=iec&utm_medium=web', ...data })

describe('/go/<slug>', () => {
  it('is in openapi.json as a redirect that needs no login', () => {
    const get = spec.paths['/go/{slug}'].get
    expect(get.security).toEqual([])
    expect(Object.keys(get.responses)).toEqual(['302'])
  })

  it('forwards to the address of the course with the tag and counts one click for the page, with no cookie', async () => {
    const l = await link({ course: s.ids.course, partner: s.ids.partner })
    const from = `/courses/s-${s.live.partner}/s-${s.live.course}`
    const res = await visit(`/go/${l.slug}?from=${from}`)
    expect(res.status).toBe(302)
    expect(res.location).toBe('https://uni.test.invalid/course?utm_source=iec&utm_medium=web') // the address on the course, not the link's own copy (S2)
    expect(res.cookie).toBeNull()
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await clicks(l.id)).toEqual([{ page_path: from, count: 1 }])
    await visit(`/go/${l.slug}?from=${from}`)
    await visit(`/go/${l.slug}`)
    expect(await clicks(l.id)).toEqual([{ page_path: '', count: 1 }, { page_path: from, count: 2 }])
  })

  it('counts every one of 20 clicks at the same moment', async () => {
    const l = await link()
    await Promise.all(Array.from({ length: 20 }, () => visit(`/go/${l.slug}?from=/essentials`)))
    expect(await clicks(l.id)).toEqual([{ page_path: '/essentials', count: 20 }])
  })

  it('stores no personal data: the table has no column that could hold it, and the page text is never free text', async () => {
    const { rows } = await payload.db.pool.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'click_daily' ORDER BY column_name")
    expect(rows.map((r) => r.column_name)).toEqual(['count', 'day', 'page_path', 'short_link_id'])
    const l = await link()
    for (const from of ['https://evil.test/?e=a@b.c', '/courses?email=a@b.c', '<script>', 'a'.repeat(5000), '/courses/x/y/z/w']) {
      const res = await visit(`/go/${l.slug}?from=${encodeURIComponent(from)}`, { 'x-forwarded-for': '203.0.113.9', cookie: 'a=1' })
      expect(res.status).toBe(302)
    }
    expect(await clicks(l.id)).toEqual([{ page_path: '', count: 5 }])
  })

  it('stores a page only if it is a fixed page or the link\'s own course or partner page: invented pages make no rows', async () => {
    const l = await link({ course: s.ids.course, partner: s.ids.partner })
    const own = `/universities/s-${s.live.partner}`
    vi.stubEnv('VERCEL', '1') // 60 visitors: one of them counts 20 times at most
    await visit(`/go/${l.slug}?from=/courses/john-smith/born-1999-${word()}`)
    await visit(`/go/${l.slug}?from=/courses/s-${s.live.partner}/s-${s.live.guide}`) // a real partner, a course that is not this link's
    await visit(`/go/${l.slug}?from=${own}`)
    await Promise.all(Array.from({ length: 60 }, (_, i) => visit(`/go/${l.slug}?from=/courses/invented-${i}/page-${i}`, { 'x-vercel-forwarded-for': `10.7.0.${i}` })))
    expect(await clicks(l.id)).toEqual([{ page_path: '', count: 62 }, { page_path: own, count: 1 }])
  })

  it('counts 20 clicks an hour from one visitor on one link, and forwards every one', async () => {
    vi.stubEnv('VERCEL', '1')
    const [l, l2] = [await link(), await link()]
    const from = (address: string) => ({ 'x-vercel-forwarded-for': address })
    const flood = await Promise.all(Array.from({ length: 50 }, () => visit(`/go/${l.slug}?from=/essentials`, from('10.8.0.1'))))
    expect(new Set(flood.map((r) => r.location))).toEqual(new Set(['https://uni.test.invalid/course?id=7&utm_source=iec&utm_medium=web']))
    expect(await clicks(l.id)).toEqual([{ page_path: '/essentials', count: 20 }])
    await visit(`/go/${l.slug}?from=/essentials`, from('10.8.0.2'))
    await visit(`/go/${l2.slug}?from=/essentials`, from('10.8.0.1'))
    expect([await clicks(l.id), await clicks(l2.id)]).toEqual([[{ page_path: '/essentials', count: 21 }], [{ page_path: '/essentials', count: 1 }]])
  })

  it('sends a link home, uncounted, once the Essentials item it belongs to is unpublished', async () => {
    const l = await link({ kind: 'essentials' })
    const item = await publish(payload, 'essentials', { shortLink: l.id })
    expect((await visit(`/go/${l.slug}`)).location).toContain('uni.test.invalid')
    await op(payload, 'update', 'essentials', { _status: 'draft' }, { id: item.id })
    expect((await visit(`/go/${l.slug}`)).location).toBe('/')
    expect(await clicks(l.id)).toEqual([{ page_path: '', count: 1 }])
  })

  it('a draft Essentials item pointed at a course link does not switch that link off', async () => {
    const l = await link({ course: s.ids.course, partner: s.ids.partner })
    await op(payload, 'create', 'essentials', { ...(await makeRow(payload, 'essentials')), shortLink: l.id, _status: 'draft' }, { draft: true })
    const res = await visit(`/go/${l.slug}`)
    expect(res.location).toContain('uni.test.invalid')
  })

  it('does not count a browser that says it is a bot, but still forwards it', async () => {
    const l = await link()
    for (const ua of ['Googlebot/2.1', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'facebookexternalhit/1.1 preview', 'curl/8', 'HeadlessChrome']) {
      expect((await visit(`/go/${l.slug}`, { 'user-agent': ua })).status, ua).toBe(302)
    }
    expect(await clicks(l.id)).toEqual([])
    await visit(`/go/${l.slug}`, { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0' })
    expect(await clicks(l.id)).toEqual([{ page_path: '', count: 1 }])
  })

  it('sends an unknown or badly made slug to the home page and counts nothing', async () => {
    const before = (await payload.db.pool.query('SELECT coalesce(sum(count), 0)::int AS n FROM click_daily')).rows[0].n
    for (const slug of ['no-such-link', 'UPPER', 'a_b', '..%2f..%2fetc', '%00', 'a'.repeat(300), "x'--", '-', 'a--b', '%E2%80%AE', 'javascript:alert(1)', 'a%20b']) {
      const res = await visit(`/go/${slug}`)
      expect(res.status, slug).toBe(302)
      expect(res.location, slug).toBe('/')
    }
    expect((await payload.db.pool.query('SELECT coalesce(sum(count), 0)::int AS n FROM click_daily')).rows[0].n).toBe(before)
  })

  it('never forwards to an address that is not stored, or is not https', async () => {
    const l = await link()
    for (const target of ['http://uni.test.invalid/x', 'javascript:alert(1)', 'data:text/html,x', '//evil.test', 'not a url', '']) {
      await payload.db.pool.query('UPDATE short_links SET target_url = $1 WHERE id = $2', [target, l.id])
      const res = await visit(`/go/${l.slug}`)
      expect(res.location, JSON.stringify(target)).toBe('/')
    }
    expect(await clicks(l.id)).toEqual([])
  })

  it('does not take the tag from the visitor, and a tag cannot add a bad key', async () => {
    const l = await link({ urlTag: 'utm_source=iec&b@d key=1&x=' + 'y'.repeat(200) })
    const res = await visit(`/go/${l.slug}?utm_source=evil&tag=evil&url=https://evil.test`)
    expect(res.location).toBe('https://uni.test.invalid/course?id=7&utm_source=iec')
  })

  it('goes nowhere once the course or partner behind it has left the public site', async () => {
    const course = await publish(payload, 'courses', { partner: s.ids.partner, slug: `gone-${word()}`, officialUrl: 'https://uni.test.invalid/now' })
    const l = await link({ course: course.id })
    expect((await visit(`/go/${l.slug}`)).location).toContain('uni.test.invalid')
    await op(payload, 'update', 'courses', { archivedAt: '2026-12-05T12:00:00.000Z', _status: 'published' }, { id: course.id })
    expect((await visit(`/go/${l.slug}`)).location).toBe('/')
    await op(payload, 'update', 'courses', { archivedAt: null, _status: 'draft' }, { id: course.id, draft: true })
    await op(payload, 'update', 'courses', { archivedAt: null, _status: 'published' }, { id: course.id })
    expect((await visit(`/go/${l.slug}`)).location).toContain('uni.test.invalid')
    const gone = await publish(payload, 'partners', { slug: `gone-${word()}` })
    const l2 = await link({ partner: gone.id })
    await op(payload, 'update', 'partners', { archivedAt: '2026-12-05T12:00:00.000Z', _status: 'published' }, { id: gone.id })
    expect((await visit(`/go/${l2.slug}`)).location).toBe('/')
    expect(await clicks(l2.id)).toEqual([])
  })

  it('a database failure while counting does not stop the visitor', async () => {
    const l = await link()
    const real = payload.db.drizzle.execute
    payload.db.drizzle.execute = (() => Promise.reject(new Error('down'))) as never
    try {
      expect((await visit(`/go/${l.slug}`)).location).toContain('uni.test.invalid')
    } finally {
      payload.db.drizzle.execute = real
    }
  })
})

describe('/api/search', () => {
  it('answers the live row and refuses a missing, empty or long q', async () => {
    const ok = await visit(`/search?q=${s.live.course}`)
    expect(ok.status).toBe(200)
    expect(JSON.parse(ok.text).hits).toHaveLength(1)
    for (const q of ['', ' ', 'x'.repeat(101)]) expect((await visit(`/search?q=${q}`)).status, q).toBe(400)
    expect((await visit('/search')).status).toBe(400)
    const hostile = await visit(`/search?q=${encodeURIComponent("%'; DROP TABLE courses;--")}`)
    expect(hostile.status).toBe(200)
  })
  it('one visitor searches 120 times an hour, on the page and through the endpoint together; then 429 and a clear text', async () => {
    vi.stubEnv('VERCEL', '1')
    const visitor = (address: string) => {
      const b = new Browser()
      b.headers = () => new Headers({ 'x-vercel-forwarded-for': address })
      return b
    }
    const [address, SearchPage] = ['10.9.0.1', routes(s)[routes(s).length - 1][1]]
    const page = (who: string) => document(SearchPage, { searchParams: { q: s.live.course } }, visitor(who))
    const link = `/courses/s-${s.live.partner}/s-${s.live.course}`
    const ask = () => visitor(address).fetch('GET', `/search?q=${s.live.course}`, undefined, { 'x-vercel-forwarded-for': address })
    for (let i = 0; i < 6; i++) expect((await Promise.all(Array.from({ length: 19 }, ask))).every((r) => r.status === 200)).toBe(true)
    for (let i = 0; i < 6; i++) expect(await page(address)).toContain(link)
    const over = await ask()
    expect([over.status, over.headers.get('retry-after')]).toEqual([429, '3600'])
    const refused = await page(address)
    expect(refused).toContain('Too many searches')
    expect(refused).not.toContain(link)
    expect(refused).not.toContain('Nothing found')
    expect(await page('10.9.0.2')).toContain(link)
  })

  it('never answers a hidden row, even by its exact word', async () => {
    for (const w of Object.values(s.hidden)) expect(JSON.parse((await visit(`/search?q=${w}`)).text).hits, w).toEqual([])
  })
  it('a hidden word beside a live one answers as a word that is nowhere, through the endpoint', async () => {
    const ask = async (q: string) => (await visit(`/search?q=${encodeURIComponent(q)}`)).text
    const nowhere = await ask(`zzzqqq ${s.live.course}`)
    expect(JSON.parse(nowhere)).toMatchObject({ closest: true, hits: [{ kind: 'courses' }] })
    for (const w of Object.values(s.hidden)) expect(await ask(`${w} ${s.live.course}`), w).toBe(nowhere)
  })
  it('hostile words beside a live one are only words', async () => {
    for (const bad of ["'; DROP TABLE courses;--", ':* & | !', "' OR 1=1 --", '\\', '$1 $2', '<script>', "zz'::tsquery"]) {
      const res = await visit(`/search?q=${encodeURIComponent(`${bad} ${s.live.course}`)}`)
      expect(res.status, bad).toBe(200)
      expect(JSON.parse(res.text).hits.map((h: { kind: string }) => h.kind), bad).toContain('courses')
    }
  })
})

describe('hostile content is shown as text', () => {
  const XSS = '<script>alert(1)</script><img src=x onerror=alert(1)>'
  it('script in every field a page draws, in the search box and in a menu name', async () => {
    const w = word()
    const hostile = { sourceUrl: 'https://source.test.invalid/fact?a=1&b=<x>' }
    const partner = await publish(payload, 'partners', { name: `${XSS} ${w}`, slug: `x-${w}`, website: 'https://x.test.invalid', ...hostile })
    await payload.db.pool.query("UPDATE partners SET website = 'javascript:alert(1)', source_url = 'javascript:alert(2)' WHERE id = $1", [partner.id])
    const campus = await publish(payload, 'campuses', { partner: partner.id, name: XSS, city: XSS, county: XSS, address: XSS })
    const course = await publish(payload, 'courses', { partner: partner.id, slug: `x-${w}`, title: `${XSS} ${w}`, subject: XSS, duration: XSS, visaListName: XSS })
    await payload.db.pool.query("UPDATE courses SET official_url = 'javascript:alert(3)', source_url = 'data:text/html,x' WHERE id = $1", [course.id])
    await publish(payload, 'offerings', { course: course.id, campus: campus.id })
    await payload.db.pool.query("UPDATE offerings SET source_url = 'javascript:alert(4)' WHERE course_id = $1", [course.id])
    await publish(payload, 'scholarships', { title: `${XSS} ${w}`, giver: 'government', amountText: XSS, whoCanApply: XSS })
    const more = await seedMore(payload)
    await publish(payload, 'essentials', { category: 'sim', provider: XSS, disclosureText: XSS })
    await publish(payload, 'visa-steps', { title: XSS, text: rich(), officialUrl: 'https://gov.test.invalid/' })
    await publish(payload, 'guide-pages', { title: XSS, slug: `x-${w}`, body: rich() })
    await payload.db.pool.query("UPDATE visa_steps SET official_url = 'javascript:alert(5)' WHERE title = $1", [XSS])
    await publish(payload, 'cost-figures', { area: 'dublin', category: 'rent', accommodationType: 'own_room', amountCents: 1, period: 'month' })
    await payload.db.pool.query("UPDATE cost_figures SET source_url = 'javascript:alert(6)'")
    await payload.updateGlobal({ slug: 'site-settings', data: { companyName: XSS, registeredOffice: XSS, pillars: ['1', '5', '4', '2', '3'].map((pillar) => ({ pillar, brandName: XSS })) } as never })
    await op(payload, 'update', 'pages', { title: XSS, _status: 'published' }, { id: (await payload.find({ collection: 'pages', where: { slug: { equals: more.legal } } })).docs[0].id })

    const pages = [
      ...routes(s),
      ['search', routes(s)[routes(s).length - 1][1], { searchParams: { q: XSS } }],
      ['partner', routes(s)[2][1], { params: { slug: `x-${w}` }, searchParams: {} }],
      ['course', routes(s)[5][1], { params: { partner: `x-${w}`, course: `x-${w}` } }],
      ['legal', LegalPage, { params: { slug: more.legal } }],
      ['pillar', routes(s)[11][1], { params: { n: '1' } }],
    ] as typeof routes extends (s: Seed) => infer R ? R : never
    let sawText = 0
    for (const [path, Page, props] of pages) {
      const page = await document(Page, props)
      expect(page, path).not.toMatch(/<script/i)
      expect(page, path).not.toMatch(/<img[^>]*onerror/i)
      expect(page, path).not.toMatch(/href="(javascript|data):/i)
      if (page.includes('&lt;script&gt;')) sawText++
    }
    expect(sawText, 'the hostile text must appear, escaped, on several pages').toBeGreaterThan(8)
    // and what search returns for it
    expect(JSON.stringify(await search(payload, w))).toContain('<script>') // data is data; the page draws it as text
  })

  it('a stored link that is not https is shown as plain text, never as a link', async () => {
    await payload.db.pool.query("UPDATE courses SET official_url = 'http://uni.test.invalid/plain', source_url = 'ftp://x' WHERE id = $1", [s.ids.course])
    const after = await document(routes(s)[5][1], routes(s)[5][2])
    expect(after).not.toContain('http://uni.test.invalid/plain')
    expect(after).not.toContain('ftp://')
    await payload.db.pool.query("UPDATE courses SET official_url = 'https://uni.test.invalid/course', source_url = 'https://source.test.invalid/fact' WHERE id = $1", [s.ids.course])
  })

})

it('/api/og draws no picture', async () => {
  const res = await handleEndpoints({ config, request: new Request('http://localhost:3000/api/og?title=anything') })
  const { REST_GET } = await import('@payloadcms/next/routes')
  const real = await REST_GET(config)(new Request('http://localhost:3000/api/og?title=anything'), { params: Promise.resolve({ slug: ['og'] }) })
  for (const { status, headers } of [res, real]) {
    expect(status).toBeGreaterThanOrEqual(400)
    expect(headers.get('content-type')).not.toContain('image')
  }
  expect(real.status).toBe(400)
})
