import { readFileSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { GET as sitemap } from '../src/app/(frontend)/sitemap.xml/route'
import robots from '../src/app/robots'
import { allowed } from './robots.helpers'
import { search } from '../src/site/search'
import { getCourse, getPartner, getSitemapRows, listCourses } from '../src/site/data'
import { parseCourseFilter } from '../src/site/rules'
import { makeRow, op, publish, rest, rich, uid } from './facts.helpers'
import { payloadInstance } from './helpers'
import { CoursePage, CoursesPage, document, EssentialsPage, make, PartnerPage, PartnersPage, routes, ScholarshipsPage, SearchPage, seed, withSettings, word, type Seed } from './public.helpers'
import { copies } from './route.helpers'

// The site's cache is Next's; here it passes straight through.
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
afterAll(async () => {
  await restore()
  await payload.destroy()
})

// What has all the words that count: the closest ones are no answer to that.
const exact = async (q: string) => {
  const { hits, closest } = await search(payload, q)
  return closest ? [] : hits
}
const everyWord = Object.values
const hiddenWords = () => everyWord(s.hidden)

describe('what a visitor can reach', () => {
  it('every page shows the live rows and none of the hidden ones', async () => {
    const seen: string[] = []
    for (const [path, Page, props] of routes(s)) {
      const page = await document(Page, props)
      seen.push(page)
      for (const w of hiddenWords()) expect(page, `${path} must not show ${w}`).not.toContain(w)
      expect(page, path).not.toContain('SECRET-NOTE')
    }
    const all = seen.join('\n')
    for (const w of [s.live.partner, s.live.course, s.live.scholarship, s.live.guide, s.live.campus]) expect(all, w).toContain(w)
  })

  it('the company details and the pillars come from settings, in the order saved', async () => {
    const page = await document(routes(s)[0][1])
    expect(page).toContain('Test Limited')
    expect(page).toContain('1 Test Street')
    expect(page.indexOf('Global')).toBeLessThan(page.indexOf('Digital'))
    expect(page.indexOf('Digital')).toBeLessThan(page.indexOf('Corporate'))
    expect(page.indexOf('Corporate')).toBeLessThan(page.indexOf('Academy'))
    expect(page.indexOf('Academy')).toBeLessThan(page.indexOf('Languages'))
  })

  it('the last error page gets the company details from the address it asks, and nothing else', async () => {
    const asked = /const COMPANY = `([^$]+)/.exec(readFileSync('src/app/global-error.tsx', 'utf8'))![1].replace('/api/', '')
    const answer = (await rest('GET', `${asked}&select[companyName]=true&select[legalForm]=true&select[companyNumber]=true&select[registeredOffice]=true`)).json()
    expect(answer).toMatchObject({ companyName: 'Test Company', legalForm: 'Test Limited', companyNumber: '000000', registeredOffice: '1 Test Street, Testville' })
    expect(Object.keys(answer)).not.toEqual(expect.arrayContaining(['trainingTopics']))
  })

  it('search finds the live row, and no hidden row by its own word', async () => {
    expect((await exact(s.live.course)).map((h) => h.href)).toEqual([`/courses/${s.slug(s.live.partner)}/${s.slug(s.live.course)}`])
    expect((await exact(s.live.partner)).map((h) => h.kind)).toContain('partners')
    expect((await exact(s.live.scholarship)).map((h) => h.kind)).toEqual(['scholarships'])
    expect((await exact(s.live.guide)).map((h) => h.kind)).toEqual(['guide-pages'])
    for (const w of hiddenWords()) expect(await search(payload, w), w).toEqual({ hits: [], closest: false, more: false })
  })

  describe('ordinary words find something (Q1)', () => {
    const k = `q${uid().replace(/\W/g, '').slice(0, 8)}`
    const titles = async (q: string) => (await exact(q)).map((h) => h.title)
    let college: { id: string; name?: unknown }
    beforeAll(async () => {
      college = await publish(payload, 'partners', { name: `Lough ${k} University`, slug: `lough-${k}` })
      await publish(payload, 'campuses', { partner: college.id, name: 'Main', city: 'Cork' })
      await op(payload, 'create', 'campuses', { ...(await makeRow(payload, 'campuses')), partner: college.id, name: 'Planned', city: `Hidden${k}`, _status: 'draft' }, { draft: true })
      const course = (title: string, level: string, subject: string) => publish(payload, 'courses', { partner: college.id, title: `${title} ${k}`, slug: title.toLowerCase().replaceAll(' ', '-'), level, subject })
      await course('MSc Computer Science', 'master', 'Computing')
      await course('Business and Law', 'bachelor', 'Business')
      await course('BSc Biotechnology', 'bachelor', 'Science')
      await course('Higher Diploma IT', 'diploma', 'Skills')
    })

    // `k` keeps the rows of other files out.
    it.each([
      ['computer science masters', 'MSc Computer Science'],
      ['cork business', 'Business and Law'],
      ['biotech', 'BSc Biotechnology'],
      ['comp', 'MSc Computer Science'],
      ['Computing MASTER’S', 'MSc Computer Science'],
      ['IT', 'Higher Diploma IT'],
      ['it courses diploma', 'Higher Diploma IT'],
      ['it law diploma', undefined],
      ['law of the business', 'Business and Law'],
    ])('%s', async (q, title) => {
      const found = await titles(`${q} ${k}`)
      if (title) expect(found).toEqual([`${title} ${k}`])
      else expect(found).toEqual([])
    })
    it("bachelor's, a city, a college name, and the beginning of a word that its stem cuts off", async () => {
      expect((await titles(`bachelor's ${k}`)).sort()).toEqual([`BSc Biotechnology ${k}`, `Business and Law ${k}`])
      expect(await titles(`Cork ${k}`)).toHaveLength(5)
      expect((await titles(`universi ${k}`)).sort()).toEqual([`BSc Biotechnology ${k}`, `Business and Law ${k}`, `Higher Diploma IT ${k}`, `Lough ${k} University`, `MSc Computer Science ${k}`])
      expect(await titles(`biotechnolog ${k}`)).toHaveLength(1)
    })
    // R1: words that fit every row on this site rule nothing out.
    it.each([
      ['computer science in ireland', 'MSc Computer Science'],
      ['Irish master degree', 'MSc Computer Science'],
      ['business course for students', 'Business and Law'],
      ['study biotechnology programme', 'BSc Biotechnology'],
      ['postgraduate', 'MSc Computer Science'],
      ['Post-graduate degrees', 'MSc Computer Science'],
      ['undergraduate law', 'Business and Law'],
      ['b.sc. biotechnology', 'BSc Biotechnology'],
    ])('%s: everyday words', async (q, title) => {
      expect(await titles(`${q} ${k}`)).toEqual([`${title} ${k}`])
    })
    it('undergraduate finds the bachelors', async () => {
      expect((await titles(`undergraduate ${k}`)).sort()).toEqual([`BSc Biotechnology ${k}`, `Business and Law ${k}`])
    })
    it.each([['visa ireland', '/visa'], ['student visa', '/visa'], ['cost of living in ireland', '/calculator']])('%s finds our own page', async (q, href) => {
      expect(await exact(q)).toContainEqual({ kind: 'pages', title: expect.any(String), href })
    })
    it('a word that fits every row still finds its own rows when it is typed alone', async () => {
      const course = await publish(payload, 'courses', { partner: college.id, title: `Irish Folklore${k}`, slug: 'folklore', level: 'short', subject: 'x' })
      expect(await titles('irish')).toContain(`Irish Folklore${k}`)
      expect(await titles('irish student')).toEqual([])
      await op(payload, 'update', 'courses', { archivedAt: new Date().toISOString() }, { id: course.id })
      expect(await titles('irish')).not.toContain(`Irish Folklore${k}`)
    })
    it('when nothing has all the words, those with the most of them come, and only those', async () => {
      const found = await search(payload, `law zzzq bachelor's ${k}`)
      expect(found).toEqual({ closest: true, more: false, hits: [expect.objectContaining({ title: `Business and Law ${k}` })] })
      // Small words take no place among the ten that are looked at.
      const long = await search(payload, `I would like to study a course of the business and law in Cork at ${k}`)
      expect(long).toEqual({ closest: true, more: false, hits: [expect.objectContaining({ title: `Business and Law ${k}` })] })
      expect(await search(payload, 'visa requirements')).toEqual({ closest: true, more: false, hits: expect.arrayContaining([expect.objectContaining({ href: '/visa' })]) })
      expect((await search(payload, `computer science masters ${k}`)).closest).toBe(false)
      expect(await search(payload, 'zzzq zzzqq')).toEqual({ hits: [], closest: false, more: false })
      expect(await search(payload, 'zzzq ireland')).toEqual({ hits: [], closest: false, more: false })
    })
    it.each([['visa', '/visa'], ['cost', '/calculator'], ['insurance', '/essentials']])('%s finds our own page', async (q, href) => {
      expect(await exact(q)).toContainEqual({ kind: 'pages', title: expect.any(String), href })
    })
    it('two letters are no beginning, common words alone find nothing', async () => {
      for (const q of [`co ${k}`, `bi ${k}`, 'the of', 's']) expect(await titles(q), q).toEqual([])
    })
    it('the city of a campus that is not on the site finds nothing', async () => {
      expect(await titles(`Hidden${k}`)).toEqual([])
    })
    it('a hidden college: its name, its city and its courses find nothing, archived or a draft', async () => {
      const hide = [{ archivedAt: new Date().toISOString() }, { _status: 'draft' }]
      for (const [i, data] of hide.entries()) {
        const p = await publish(payload, 'partners', { name: `Secret${i}${k}`, slug: `secret-${i}-${k}` })
        await publish(payload, 'campuses', { partner: p.id, name: 'Main', city: `Town${i}${k}` })
        await publish(payload, 'courses', { partner: p.id, title: `Plain${i}${k}`, slug: 'plain', level: 'master', subject: 'x' })
        const words = [`Secret${i}${k}`, `Town${i}${k}`, `Plain${i}${k}`, `Plain${i}${k} masters`]
        for (const w of words) expect((await titles(w)).length, `${w}, while it is on the site`).toBeGreaterThan(0)
        await op(payload, 'update', 'partners', data, { id: p.id })
        for (const w of words) expect(await titles(w), w).toEqual([])
        // Beside a word that is there, it answers exactly as a word that is nowhere.
        for (const w of [`Secret${i}${k}`, `Town${i}${k}`, `Plain${i}${k}`]) for (const beside of ['masters', `business ${k}`, 'visa', 'ireland']) {
          expect(await search(payload, `${w} ${beside}`), `${w} ${beside}`).toEqual(await search(payload, `zzzq${i}${k} ${beside}`))
        }
      }
    })
  })

  it('"Nothing found." leads on: all courses, and a consultation (Q2)', async () => {
    const at = async (q: string) => document(routes(s).find(([path]) => path === '/search')![1], { searchParams: { q } })
    const none = await at('zzzqqq')
    expect(none).toMatch(/Nothing found\.\s*<a href="\/courses">See all courses<\/a>/)
    expect(none).toMatch(/<a href="\/account\/consultations">Book a consultation<\/a>/)
    expect(await at(s.live.course)).not.toContain('See all courses')
  })

  it('the page says when nothing has all the words, and only then', async () => {
    const at = async (q: string) => document(routes(s).find(([path]) => path === '/search')![1], { searchParams: { q } })
    const said = 'Nothing has all of your words. These come closest.'
    const near = await at(`${s.live.course} zzzqqq`)
    expect(near).toContain(said)
    expect(near).toContain(`/${s.slug(s.live.course)}"`)
    expect(near).not.toContain('Nothing found.')
    for (const q of [s.live.course, `${s.live.course} in ireland`, 'zzzqqq', 'zzzqqq zzzq']) expect(await at(q), q).not.toContain(said)
  })

  it('search takes odd input without an error', async () => {
    for (const q of ['"', '-', '&', '|', '!!', "'; DROP TABLE courses; --", '<script>alert(1)</script>', 'a'.repeat(100), ':* & |', '\\', "½ é's :*", 'a b c d e f g h i j k l m', '\u0000x', '%_%', '\u{1F600} ok']) {
      await expect(search(payload, q), q).resolves.toMatchObject({ hits: expect.any(Array) })
    }
  })

  it('the sitemap lists live rows and no hidden one', async () => {
    const xml = await (await sitemap()).text()
    expect(xml).toContain(`/universities/${s.slug(s.live.partner)}</loc>`)
    expect(xml).toContain(`/courses/${s.slug(s.live.partner)}/${s.slug(s.live.course)}</loc>`)
    for (const w of hiddenWords()) expect(xml, w).not.toContain(w)
    expect((await getSitemapRows()).courses).toContain(`${s.slug(s.live.partner)}/${s.slug(s.live.course)}`)
  })

  it('robots.txt lets a crawler open every address in the sitemap', async () => {
    const xml = await (await sitemap()).text()
    const paths = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => new URL(m[1]).pathname)
    expect(paths).toContain(`/courses/${s.slug(s.live.partner)}/${s.slug(s.live.course)}`)
    expect(paths.filter((p) => !allowed(robots().rules as { allow: string[]; disallow: string[] }, p))).toEqual([])
  })

  it('says that there are more hits than the 30 it gives, and each scholarship leads to its own place on the page', async () => {
    const k = word()
    const first = await make(payload, 'scholarships', { title: `Award ${k}`, giver: 'government' })
    await copies(payload, 'scholarships', first.id, 29, { title: `'Award ${k} ' || n` })
    const exactly = await search(payload, k)
    expect(exactly.hits).toHaveLength(30)
    expect(exactly.more).toBe(false)
    expect(new Set(exactly.hits.map((h) => h.href)).size).toBe(30)
    expect(exactly.hits.map((h) => h.href)).toContain(`/scholarships#${first.id}`)
    expect(await document(ScholarshipsPage)).toContain(`id="${first.id}"`)
    await copies(payload, 'scholarships', first.id, 1, { title: `'Award ${k} last'` })
    const over = await search(payload, k)
    expect(over.hits).toHaveLength(30)
    expect(over.more).toBe(true)
    await payload.db.pool.query('DELETE FROM scholarships WHERE title LIKE $1', [`Award ${k}%`])
  })

  describe('providers of Student Essentials (D-322)', () => {
    const k = `sc${word()}`
    let link: string
    const provider = (name: string, category: string, draft = false) => make(payload, 'essentials', { provider: name, category, shortLink: link }, draft)
    beforeAll(async () => {
      link = (await op(payload, 'create', 'short-links', { slug: k, targetUrl: 'https://e.test.invalid' })).id as string
      await provider(`Three${k}`, 'sim')
      await provider(`Swiss${k} Care`, 'insurance')
      await provider(`Second${k}`, 'insurance')
      await provider(`Hidden${k}`, 'sim', true)
    })
    afterAll(async () => {
      for (const [table, column] of [['essentials', 'provider'], ['courses', 'title'], ['scholarships', 'title']]) await payload.db.pool.query(`DELETE FROM ${table} WHERE ${column} LIKE $1`, [`%${k}%`])
    })

    it('are found by name, also with the word of their kind, and lead to our own page', async () => {
      const three = { kind: 'essentials', title: `Three${k}`, href: '/essentials#e-sim', category: 'sim' }
      for (const q of [`Three${k}`, `THREE${k} sim`, `three${k} ireland`]) expect(await exact(q), q).toEqual([three])
      expect(await exact(`swiss${k}`)).toEqual([{ kind: 'essentials', title: `Swiss${k} Care`, href: '/essentials#e-insurance', category: 'insurance' }])
      expect(await document(EssentialsPage)).toContain('id="e-sim"')
      const page = await document(SearchPage, { searchParams: { q: `Three${k}` } })
      expect(page).toContain(`<a href="/essentials#e-sim">Three${k}</a> (Student Essentials: SIM cards)`)
    })
    it('a draft never comes up', async () => {
      expect(await search(payload, `Hidden${k}`)).toEqual({ hits: [], closest: false, more: false })
    })
    it('the words of a kind lead to the Essentials page and pull in no provider', async () => {
      for (const q of ['health insurance', 'SIM', 'sim cards', 'insurance']) {
        const { hits } = await search(payload, q)
        expect(hits, q).toContainEqual(expect.objectContaining({ href: '/essentials' }))
        expect(hits.filter((h) => h.title.includes(k)), q).toEqual([])
      }
    })
    it('stand under everything else, and not at all when they have only some of the words', async () => {
      const course = await make(payload, 'courses', { partner: s.ids.partner, title: `Year three${k} Nursing`, slug: `y-${k}`, level: 'bachelor', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
      await make(payload, 'scholarships', { title: `Award three${k}`, giver: 'government' })
      const { hits } = await search(payload, `three${k}`)
      expect(hits.map((h) => h.kind).slice(-1)).toEqual(['essentials'])
      expect(hits).toHaveLength(3)
      expect((await search(payload, `three${k} year degree`)).hits.map((h) => h.title)).toEqual([course.title])
      expect((await search(payload, `swiss${k} nursing`)).hits.filter((h) => h.kind === 'essentials')).toEqual([])
    })
    it('odd texts find nothing and break nothing', async () => {
      for (const q of ["' OR 1=1 --", `three${k}:* | sim`, '%', '$1', `three${k}' & '`]) await expect(search(payload, q), q).resolves.toBeDefined()
    })
  })

  it('a hidden course has no page, and a hidden partner has none', async () => {
    for (const w of [s.hidden.draftCourse, s.hidden.archivedCourse, s.hidden.archivedPartner, s.hidden.draftPartner]) {
      expect(await getCourse(s.slug(s.live.partner), s.slug(w)), w).toBeNull()
      expect(await getCourse(s.slug(w), s.slug(w)), w).toBeNull()
    }
    expect(await getPartner(s.slug(s.hidden.archivedPartner))).toBeNull()
    expect(await getPartner(s.slug(s.hidden.draftPartner))).toBeNull()
  })
})

describe('the course filter', () => {
  it('filters by partner, campus and level', async () => {
    const f = (q: Record<string, string>) => listCourses({ ...parseCourseFilter(q), page: 1 })
    const ids = async (q: Record<string, string>) => (await f(q)).courses.map((c) => c.id)
    const mine = { partner: s.slug(s.live.partner) }
    expect(await ids(mine)).toEqual([s.ids.course])
    expect(await ids({ ...mine, level: 'master' })).toEqual([s.ids.course])
    expect(await ids({ ...mine, level: 'bachelor' })).toEqual([])
    expect(await ids({ ...mine, campus: s.ids.campus })).toEqual([s.ids.course])
    expect(await ids({ ...mine, campus: uid() })).toEqual([])
    expect(await ids({ partner: 'no-such-partner' })).toEqual([])
  })

  it('odd values are an empty list or the first page, never an error', async () => {
    for (const q of [{ level: 'phd' }, { level: ['master', 'bachelor'] }, { partner: '../etc' }, { campus: 'x' }, { partner: 'a\0b' }, { level: 'x'.repeat(5000) }, { page: '-3' }, { page: '1e9' }, { page: 'abc' }, { page: ['1', '2'] }]) {
      const filter = parseCourseFilter(q as never)
      expect(filter.page, JSON.stringify(q)).toBeGreaterThanOrEqual(1)
      await expect(listCourses(filter), JSON.stringify(q)).resolves.toBeDefined()
    }
    expect(parseCourseFilter({ level: 'phd' }).bad).toBe(true)
    const page = await document(routes(s)[3][1], { searchParams: { level: 'phd', partner: ['a', 'b'] } })
    expect(page).toContain('No courses match')
  })

  it('a university with no courses says courses are coming soon', async () => {
    const lonely = await publish(payload, 'partners', { name: 'Lonely', slug: `lonely-${word()}` })
    const page = await document(routes(s)[2][1], { params: { slug: lonely.slug as string }, searchParams: {} })
    expect(page).toContain('Courses coming soon.')
  })
})

describe('where each fact comes from', () => {
  const host = (name: string, k: string) => `${name}-${k}.test.invalid`
  const src = (name: string, k: string, checkedOn = '2026-12-01T12:00:00.000Z', reviewEveryMonths = 60) => ({ sourceUrl: `https://${host(name, k)}/f`, checkedOn, reviewEveryMonths })

  it('the partner, the course, each campus and each offering show their own source, checked date and overdue note', async () => {
    const k = word()
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid', ...src('partner', k) })
    const campus = await make(payload, 'campuses', { partner: partner.id, name: `Campus ${k}`, city: 'Town', ...src('campus', k) })
    const hiddenCampus = await make(payload, 'campuses', { partner: partner.id, name: `Hidden ${k}`, ...src('hidden', k) }, true)
    const course = await make(payload, 'courses', { partner: partner.id, title: `Course ${k}`, slug: `c-${k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c', ...src('course', k) })
    const offering = (campusId: string, month: number, fee: number, source: object) => make(payload, 'offerings', { course: course.id, campus: campusId, intakeMonth: month, intakeYear: 2027, feeNonEuCents: fee, ...source })
    await offering(campus.id, 1, 1111100, src('fee-fresh', k))
    await offering(campus.id, 9, 2222200, src('fee-overdue', k, '2026-01-01T12:00:00.000Z', 1)) // checked in January, due again in February
    await offering(hiddenCampus.id, 5, 9999900, src('fee-hidden', k))
    const page = await document(CoursePage, { params: { partner: `u-${k}`, course: `c-${k}` } })
    for (const name of ['partner', 'campus', 'course', 'fee-fresh', 'fee-overdue']) expect(page, name).toContain(host(name, k))
    // the unpublished campus and its offering are not on the page at all
    for (const w of [`Hidden ${k}`, host('hidden', k), host('fee-hidden', k), '99,999']) expect(page, w).not.toContain(w)
    const [fresh, overdue, ...more] = page.split('<tr>').slice(2).map((r) => r.split('</tr>')[0]) // after the header row
    expect(more).toEqual([])
    expect(fresh).toContain(host('fee-fresh', k))
    expect(fresh).toContain(host('campus', k))
    expect(fresh).not.toContain('being rechecked')
    expect(overdue).toContain(host('fee-overdue', k))
    expect(overdue).toContain(host('campus', k))
    expect(overdue).toContain('being rechecked')
    expect(overdue).toContain('confirm it on the official page')
  })
})

describe('the university page shows where its facts come from', () => {
  it('the university and each campus show their source and checked date, and the note once past their date', async () => {
    const k = word()
    const src = (name: string, checkedOn: string, reviewEveryMonths: number) => ({ sourceUrl: `https://${name}-${k}.test.invalid/f`, checkedOn, reviewEveryMonths })
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid', ...src('partner', '2026-01-01T12:00:00.000Z', 1) }) // overdue
    await make(payload, 'campuses', { partner: partner.id, name: `Fresh ${k}`, ...src('fresh', '2026-12-01T12:00:00.000Z', 60) })
    await make(payload, 'campuses', { partner: partner.id, name: `Old ${k}`, ...src('old', '2026-01-01T12:00:00.000Z', 1) }) // overdue
    await make(payload, 'campuses', { partner: partner.id, name: `Draft ${k}`, ...src('draft', '2026-12-01T12:00:00.000Z', 60) }, true)
    const page = await document(PartnerPage, { params: { slug: `u-${k}` }, searchParams: {} })
    for (const name of ['partner', 'fresh', 'old']) expect(page, name).toContain(`${name}-${k}.test.invalid`)
    expect(page).not.toContain(`draft-${k}`)
    const items = page.split('<li>').map((i) => i.split('</li>')[0])
    const fresh = items.find((i) => i.includes(`Fresh ${k}`))!
    const old = items.find((i) => i.includes(`Old ${k}`))!
    expect(fresh).toContain('Checked')
    expect(fresh).not.toContain('being rechecked')
    expect(old).toContain('being rechecked')
    expect(page.split(`Fresh ${k}`)[0]).toContain('being rechecked') // the university's own note comes before the campuses
  })
})

describe('course cards', () => {
  const LIST = { level: undefined, partner: undefined, campus: undefined, page: 1 }
  const world = async (n: number) => {
    const k = word()
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid' })
    const campus = await make(payload, 'campuses', { partner: partner.id, name: `Campus ${k}`, city: 'Town' })
    const hidden = await make(payload, 'campuses', { partner: partner.id, name: `Hidden ${k}` }, true)
    const courses = []
    for (let i = 0; i < n; i++) {
      const c = await make(payload, 'courses', { partner: partner.id, title: `Course ${k} ${i}`, slug: `c-${k}-${i}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
      await make(payload, 'offerings', { course: c.id, campus: campus.id, intakeMonth: 9, intakeYear: 2027, feeNonEuCents: 100 })
      await make(payload, 'offerings', { course: c.id, campus: hidden.id, intakeMonth: 1, intakeYear: 2028, feeNonEuCents: 100 })
      courses.push(c)
    }
    return { k, slug: `u-${k}`, partner: partner.id }
  }
  const statements = async (run: () => Promise<unknown>) => {
    const spy = vi.spyOn(payload.db.pool, 'query')
    try {
      await run()
      return spy.mock.calls.length
    } finally {
      spy.mockRestore()
    }
  }

  it('show where the course is taught and a link to the official page, never an unpublished campus', async () => {
    const w = await world(3)
    const { courses } = await listCourses({ ...LIST, partner: w.slug })
    expect(courses).toHaveLength(3)
    for (const c of courses) expect(c.campuses).toEqual([{ name: `Campus ${w.k}`, city: 'Town' }])
    const page = await document(PartnerPage, { params: { slug: w.slug }, searchParams: {} })
    expect(page).toContain(`Campus ${w.k}, Town`)
    expect(page).not.toContain(`Hidden ${w.k}`)
    // Publishing made each course its own counted link, so none goes straight to the official page.
    expect(new Set(page.match(new RegExp(`/go/c-${w.k}-\\d-[0-9a-f]{8}\\?from=/universities/${w.slug}`, 'g'))).size).toBe(3)
    expect(page.match(/Official course page/g)).toHaveLength(3)
    expect(page).not.toContain('href="https://u.test.invalid/c"')
  })

  it('a course without a public intake says so in the list and on its page, and only that course', async () => {
    const TBC = 'Campus and intake to be confirmed'
    const w = await world(1)
    expect(await document(PartnerPage, { params: { slug: w.slug }, searchParams: {} })).not.toContain(TBC)
    expect(await document(CoursePage, { params: { partner: w.slug, course: `c-${w.k}-0` } })).not.toContain(TBC)
    const bare = await make(payload, 'courses', { partner: w.partner, title: `Bare ${w.k}`, slug: `bare-${w.k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/b' })
    const hidden = await make(payload, 'campuses', { partner: w.partner, name: `Hidden2 ${w.k}` }, true)
    await make(payload, 'offerings', { course: bare.id, campus: hidden.id, intakeMonth: 1, intakeYear: 2028, feeNonEuCents: 100 }) // of an unpublished campus: still nothing to show
    for (const [Page, props] of [
      [PartnerPage, { params: { slug: w.slug }, searchParams: {} }],
      [CoursesPage, { searchParams: { partner: w.slug } }],
      [CoursePage, { params: { partner: w.slug, course: `bare-${w.k}` } }],
    ] as const) {
      const page = await document(Page as never, props)
      expect(page).toContain(`Bare ${w.k}`)
      expect(page.split(TBC)).toHaveLength(2) // once: the course with an intake does not say it
      expect(page).not.toContain(`Hidden2 ${w.k}`)
    }
  })

  it('cost the same number of queries for 2 courses as for 12', async () => {
    const [small, big] = [await world(2), await world(12)]
    const [a, b] = [await statements(() => listCourses({ ...LIST, partner: small.slug })), await statements(() => listCourses({ ...LIST, partner: big.slug }))]
    expect(b).toBe(a)
  })
})

describe('the visa checklist', () => {
  it('words its links as official guidance, not as a course page', async () => {
    await publish(payload, 'visa-steps', { title: `Step ${word()}`, officialUrl: 'https://gov.test.invalid/visa' })
    const [, Page, props] = routes(s).find(([path]) => path === '/visa')!
    const page = await document(Page, props)
    expect(page).toContain('href="https://gov.test.invalid/visa"')
    expect(page).toContain('Official guidance for this step')
    expect(page).not.toContain('Official course page')
  })
})

describe('the course filter', () => {
  const two = async () => {
    const k = word()
    const a = await make(payload, 'partners', { name: `A ${k}`, slug: `a-${k}`, website: 'https://a.test.invalid' })
    const b = await make(payload, 'partners', { name: `B ${k}`, slug: `b-${k}`, website: 'https://b.test.invalid' })
    const campusA = await make(payload, 'campuses', { partner: a.id, name: `CampusA ${k}` })
    const hiddenA = await make(payload, 'campuses', { partner: a.id, name: `HiddenA ${k}` }, true)
    const course = (p: { id: string }, title: string) => make(payload, 'courses', { partner: p.id, title, slug: title.toLowerCase().replace(/\W+/g, '-'), level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://x.test.invalid/c' })
    const onlyAtCampus = await course(a, `AtCampus ${k}`)
    const onlyHidden = await course(a, `AtHidden ${k}`)
    await course(b, `OfB ${k}`)
    await make(payload, 'offerings', { course: onlyAtCampus.id, campus: campusA.id, intakeMonth: 9, intakeYear: 2027, feeNonEuCents: 100 })
    await make(payload, 'offerings', { course: onlyHidden.id, campus: hiddenA.id, intakeMonth: 9, intakeYear: 2027, feeNonEuCents: 100 })
    return { k, a, b, campusA, hiddenA }
  }
  const list = (searchParams: Record<string, string>) => document(CoursesPage, { searchParams })

  it('a campus that is not public is ignored, not used to list its courses', async () => {
    const w = await two()
    const page = await list({ partner: `a-${w.k}`, campus: w.hiddenA.id })
    expect(page).toContain(`AtCampus ${w.k}`) // the campus filter is dropped, so every course of the university shows
    expect(page).toContain(`AtHidden ${w.k}`)
    const direct = await listCourses({ level: undefined, partner: `a-${w.k}`, campus: w.hiddenA.id, page: 1 })
    expect(direct.courses).toEqual([]) // and the loader alone refuses it too
  })

  it('a campus of another university is dropped when the university changes: the box shows Any and so does the list', async () => {
    const w = await two()
    const page = await list({ partner: `b-${w.k}`, campus: w.campusA.id })
    expect(page).toContain(`OfB ${w.k}`)
    expect(page).not.toContain('No courses match')
    expect(await list({ campus: w.campusA.id })).not.toContain('No courses match') // no university: campus has no meaning
  })

  it('a page number past the end shows the last page, not "coming soon"', async () => {
    const w = await two()
    const page = await document(PartnerPage, { params: { slug: `b-${w.k}` }, searchParams: { page: '77' } })
    expect(page).toContain(`OfB ${w.k}`)
    expect(page).not.toContain('coming soon')
  })
})

describe('smaller things on the pages', () => {
  it('every page type has its own title (pillars included); the title is not left to the layout', async () => {
    const found = new Map(Object.entries(import.meta.glob('../src/app/\\(frontend\\)/\\(site\\)/**/page.tsx', { eager: true })).map(([, m]) => [(m as { default: unknown }).default, m as { metadata?: { title?: unknown }; generateMetadata?: (p: unknown) => Promise<{ title?: unknown }> }]))
    expect(found.size).toBeGreaterThan(10)
    for (const [path, Page, props] of routes(s)) {
      if (path === '/') continue // the home page is the site name
      const mod = found.get(Page)
      const meta = mod?.generateMetadata ? await mod.generateMetadata({ params: Promise.resolve(props.params ?? {}), searchParams: Promise.resolve(props.searchParams ?? {}) }) : mod?.metadata
      expect(typeof meta?.title === 'string' && meta.title.length > 0, `${path} needs its own title`).toBe(true)
    }
  })

  it('the sitemap lists the pillar pages', async () => {
    const xml = await (await sitemap()).text()
    for (const n of [1, 2, 3, 4, 5]) expect(xml).toContain(`/pillars/${n}</loc>`)
  })

  it('a published legal page outside the fixed list is linked in the footer, after the fixed ones', async () => {
    const title = `Extra ${word()}`
    const extra = await publish(payload, 'pages', { title, slug: `x-${word()}`, body: rich() })
    const page = await document(CoursesPage, { searchParams: {} })
    expect(page).toContain(`/pages/${extra.slug}`)
    const fixed = page.indexOf('/pages/about')
    if (fixed >= 0) expect(page.indexOf(`/pages/${extra.slug}`)).toBeGreaterThan(fixed)
  })

  it('a logo keeps its shape: no fixed width and height on the image', async () => {
    const media = await payload.create({ collection: 'media', data: { alt: 'Logo' }, file: { data: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'), mimetype: 'image/png', name: `${word()}.png`, size: 70 } })
    const p = await make(payload, 'partners', { name: `Logo ${word()}`, slug: `l-${word()}`, website: 'https://l.test.invalid', logoPermissionOn: '2026-01-05T12:00:00.000Z', logo: media.id })
    for (const page of [await document(PartnersPage), await document(PartnerPage, { params: { slug: p.slug }, searchParams: {} })]) {
      expect(page).toContain('<img ')
      expect(page).not.toMatch(/<img[^>]*(width|height)="/)
      expect(page).toMatch(/<img[^>]*height:auto/)
    }
  })
})

describe('being rechecked', () => {
  it('shows the note on a course page once the fact is overdue, and not before', async () => {
    const [path, Page, props] = routes(s)[5]
    expect(await document(Page, props), path).not.toContain('being rechecked')
    await op(payload, 'update', 'courses', { reviewEveryMonths: 1, checkedOn: '2026-01-01T12:00:00.000Z', _status: 'published' }, { id: s.ids.course })
    expect(await document(Page, props)).toContain('being rechecked')
    await op(payload, 'update', 'courses', { reviewEveryMonths: 60, checkedOn: '2026-12-01T12:00:00.000Z', _status: 'published' }, { id: s.ids.course })
    expect(await document(Page, props)).not.toContain('being rechecked')
  })
})

// The database raises the site's version number when a row the public sees changes (see integration.siteVersion.test.ts for
// the cases of transactions and tables). Here: every way a row of every collection can change, through Payload.
describe('every change to a public collection raises the version', () => {
  const CONTENT = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost-figures', 'essentials', 'guide-pages', 'visa-steps', 'pages', 'short-links']
  const version = async () => Number((await payload.db.pool.query('SELECT n FROM site_version WHERE id = 1')).rows[0]?.n ?? 0)
  const create = (slug: string) =>
    slug === 'pages'
      ? publish(payload, 'pages', { title: 'P', slug: `p-${word()}`, body: rich() })
      : slug === 'short-links'
        ? op(payload, 'create', 'short-links', { slug: `go-${word()}`, targetUrl: 'https://uni.test.invalid/x', kind: 'partner_course' })
        : publish(payload, slug)

  const deletable: string[] = []
  it.each(CONTENT)('%s: create, update, unpublish, publish, archive, restore and delete each raise it', async (slug) => {
    const config = (payload.collections as unknown as Record<string, { config: { versions?: { drafts?: unknown }; flattenedFields: { name: string }[] } }>)[slug].config
    const drafts = Boolean(config.versions && config.versions.drafts)
    const archivable = config.flattenedFields.some((f) => f.name === 'archivedAt')
    const step = async (name: string, run: () => Promise<unknown>) => {
      const before = await version()
      await run()
      expect(await version(), `${slug}: ${name} must raise the version`).toBeGreaterThan(before)
    }
    let id = ''
    await step('create', async () => (id = (await create(slug)).id))
    await step('update', () => op(payload, 'update', slug, {}, { id }))
    if (drafts) {
      await step('unpublish', () => op(payload, 'update', slug, { _status: 'draft' }, { id }))
      await step('publish', () => op(payload, 'update', slug, { _status: 'published' }, { id }))
    }
    if (archivable) {
      await step('archive', () => op(payload, 'update', slug, { archivedAt: '2026-12-03T12:00:00.000Z' }, { id }))
      await step('restore', () => op(payload, 'update', slug, { archivedAt: null }, { id }))
    }
    // What was on the site is never deleted, so a draft goes; some collections are never deleted at all: that refusal is itself the rule
    if (drafts) {
      await expect(op(payload, 'delete', slug, {}, { id })).rejects.toThrow(/never deleted|was on the site/)
      id = (await op(payload, 'create', slug, await makeRow(payload, slug), { draft: true })).id
    }
    const before = await version()
    const refused = await op(payload, 'delete', slug, {}, { id }).then(
      () => false,
      (e: Error) => (/never deleted/.test(e.message) ? true : Promise.reject(e)),
    )
    if (!refused) {
      expect(await version(), `${slug}: delete must raise the version`).toBeGreaterThan(before)
      deletable.push(slug)
    }
  })

  it('the collections that can be deleted at all were all tested', () => {
    expect(deletable).toEqual(expect.arrayContaining(['partners', 'campuses', 'pages', 'short-links']))
  })

  it('settings and uploaded images raise it too', async () => {
    const before = await version()
    await payload.updateGlobal({ slug: 'site-settings', data: { companyName: 'Test Company' } })
    expect(await version()).toBeGreaterThan(before)
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
    const mid = await version()
    await payload.create({ collection: 'media', data: { alt: 'x' }, file: { data: png, mimetype: 'image/png', name: `${word()}.png`, size: png.length } })
    expect(await version()).toBeGreaterThan(mid)
  })

  it('a change that is rolled back leaves the version alone', async () => {
    const row = { ...(await makeRow(payload, 'scholarships')), _status: 'published' } // its own rows are made first, outside the transaction
    const before = await version()
    const transactionID = await payload.db.beginTransaction()
    await op(payload, 'create', 'scholarships', row, { req: { transactionID } } as never)
    await payload.db.rollbackTransaction(transactionID as never)
    expect(await version()).toBe(before)
  })
})

describe('cost figures', () => {
  const figure = (data: Record<string, unknown>) => publish(payload, 'cost-figures', data)
  it('area is dublin or rest_of_ireland only', async () => {
    for (const area of ['dublin', 'rest_of_ireland']) await expect(figure({ area })).resolves.toBeDefined()
    for (const area of ['Dublin', 'cork', '', 'dublin ']) await expect(figure({ area }), area).rejects.toThrow(/invalid/i)
  })
  it('rent needs an accommodation type; nothing else may have one', async () => {
    await expect(figure({ category: 'rent', accommodationType: 'own_room' })).resolves.toBeDefined()
    await expect(figure({ category: 'rent', accommodationType: undefined })).rejects.toThrow(/invalid/i)
    await expect(figure({ category: 'rent', accommodationType: 'castle' })).rejects.toThrow(/invalid/i)
    await expect(figure({ category: 'food', accommodationType: 'own_room' })).rejects.toThrow(/invalid/i)
    await expect(figure({ category: 'food', accommodationType: undefined })).resolves.toBeDefined()
  })
  it('insurance is a category', async () => {
    await expect(figure({ category: 'insurance', accommodationType: undefined, amountCents: 60000, period: 'year' })).resolves.toMatchObject({ category: 'insurance' })
  })
})
