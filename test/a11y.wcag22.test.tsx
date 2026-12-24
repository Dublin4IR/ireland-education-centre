import axe from 'axe-core'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import QuotePage from '../src/app/(frontend)/(site)/corporate/quote/page'
import ConfirmPage from '../src/app/(frontend)/(site)/notify/confirm/page'
import NotifyPage from '../src/app/(frontend)/(site)/notify/[pillar]/page'
import UnsubscribePage from '../src/app/(frontend)/(site)/notify/unsubscribe/page'
import { op } from './facts.helpers'
import { run } from './a11y.wcag22.helpers'
import { payloadInstance } from './helpers'
import { document, LegalPage, make, NotFound, PartnerPage, CoursePage, CoursesPage, PillarPage, routes, seed, seedMore, whole, withSettings, word, type Seed } from './public.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

// M5 accessibility sweep (L1-22, T1-14): axe-core with the WCAG 2.0, 2.1 and 2.2 rules of levels A and AA, plus its
// best-practice rules (one main, one h1, landmarks), on every page type, with data that looks like the real thing:
// long names, accents, Irish, Arabic and Chinese text, rich text with headings, lists and links, a list of more than
// one page, and the empty and error states of the forms. The existing a11y.public.test.tsx runs axe's default rules;
// this adds the named WCAG tags and the realistic data. The launch pass by hand (keyboard and screen reader) is not
// something a test can do and stays a launch task (D-165 for colour contrast, which needs the designs).
const para = (text: string, extra: object[] = []) => ({ type: 'paragraph', format: '', indent: 0, version: 1, direction: null, children: [t(text), ...extra] })
const t = (text: string, format = 0) => ({ type: 'text', text, detail: 0, format, mode: 'normal', style: '', version: 1 })
const heading = (tag: string, text: string) => ({ type: 'heading', tag, format: '', indent: 0, version: 1, direction: null, children: [t(text)] })
const list = (listType: string, items: string[]) => ({
  type: 'list', listType, tag: listType === 'number' ? 'ol' : 'ul', start: 1, format: '', indent: 0, version: 1, direction: null,
  children: items.map((i, n) => ({ type: 'listitem', value: n + 1, format: '', indent: 0, version: 1, direction: null, children: [t(i)] })),
})
const anchor = (url: string, text: string) => ({ type: 'link', fields: { linkType: 'custom', url, newTab: false }, format: '', indent: 0, version: 3, direction: null, children: [t(text)] })
const article = () => ({
  root: {
    type: 'root', format: '', indent: 0, version: 1, direction: null,
    children: [
      para('Moving to Ireland to study is a big step. This guide walks through the first weeks, in the order most students need them.', [anchor('https://gov.test.invalid/visa', ' The official page.')]),
      heading('h2', 'Before you travel'),
      list('bullet', ['Check that your passport is valid for the whole course.', 'Keep paper and digital copies of your offer letter.', 'Book the first week of accommodation.']),
      heading('h3', 'Money'),
      para('Bring some euro for the first days. A bank account usually takes a week or more to open.', [t(' Bold words.', 1), t(' Slanted words.', 2)]),
      heading('h2', 'When you arrive'),
      list('number', ['Register with the immigration service.', 'Get a student travel card.', 'Say hello to your tutor.']),
      para('Questions? Write to us at ', [anchor('mailto:hello@test.invalid', 'hello@test.invalid')]),
    ],
  },
})

let payload: Payload
let s: Seed
let more: Awaited<ReturnType<typeof seedMore>>
let restore: () => Promise<void>
let pages: [string, string][] = []
const slugs: { partner: string; courses: string[] } = { partner: '', courses: [] }

const startedAt = new Date()
beforeAll(async () => {
  payload = await payloadInstance()
  restore = await withSettings(payload)
  s = await seed(payload)
  more = await seedMore(payload)
  // One university with the long, accented name of a real one, and 24 courses: more than a page (20) of the course list.
  const key = word()
  const partner = await make(payload, 'partners', { name: `Université Saint-Étienne d'Irlande, École Supérieure de Technologie et des Métiers du Numérique ${key}`, slug: `real-${key}`, website: 'https://real.test.invalid' })
  slugs.partner = `real-${key}`
  const campuses = await Promise.all(['Cork', 'Galway', 'Béal Feirste'].map((city) => make(payload, 'campuses', { partner: partner.id, name: `Campus ${city} ${key}`, city, county: city === 'Cork' ? 'Co. Cork' : 'Co. Galway', address: '1 Sráid an Phoist, Test' })))
  const titles = [
    `Máistreacht sa Ríomhaireacht agus san Intleacht Shaorga ${key}`,
    `数据科学与人工智能硕士 ${key}`,
    `ماجستير في الهندسة المدنية والبنية التحتية ${key}`,
    `Master of Science in Applied Computational Statistics and Machine Learning for Public Health Policy, Part-Time, Evening Delivery with Industry Placement and Optional Research Dissertation ${key}`,
    ...Array.from({ length: 20 }, (_, i) => `Higher Diploma in Subject ${i + 1} ${key}`),
  ]
  for (const [i, title] of titles.entries()) {
    const course = await make(payload, 'courses', {
      partner: partner.id, title, slug: `real-${key}-${i}`, level: ['bachelor', 'master', 'diploma', 'short'][i % 4], subject: ['Computing', 'Engineering', 'Business', 'Health'][i % 4],
      duration: i % 2 ? '2 years part-time' : '1 year', visaStatus: i % 3 ? 'on_list' : 'not_on_list', officialUrl: 'https://real.test.invalid/course', visaListName: 'Test list',
    })
    slugs.courses.push(`real-${key}-${i}`)
    for (const [c, campus] of campuses.entries()) await make(payload, 'offerings', { course: course.id, campus: campus.id, intakeMonth: [1, 5, 9][c], intakeYear: 2027, feeNonEuCents: 1_250_000 + i * 10_000, feeEuCents: 600_000 })
  }
  await make(payload, 'scholarships', { title: `Scholarship with a rather long name for international postgraduate research students ${key}`, giver: 'government', amountText: 'Up to 10,000 euro', whoCanApply: 'Students from outside the EU' })
  await make(payload, 'guide-pages', { title: `Arriving in Ireland: the first four weeks ${key}`, slug: `arriving-${key}`, body: article() })
  await op(payload, 'update', 'pages', { body: article(), _status: 'published' }, { id: (await payload.find({ collection: 'pages', where: { slug: { equals: more.legal } } })).docs[0].id })

  const token = 'a'.repeat(64)
  const all: [string, (p: never) => unknown, Record<string, unknown>][] = [
    ...routes(s),
    ['/courses?page=1', CoursesPage, { searchParams: {} }],
    ['/courses?page=2', CoursesPage, { searchParams: { page: '2' } }],
    [`/courses?partner=real&page=2`, CoursesPage, { searchParams: { partner: slugs.partner, page: '2' } }], // the shared database holds other courses, so page 2 of the whole list is not ours
    ['/courses?partner=real&level=master', CoursesPage, { searchParams: { partner: slugs.partner, level: 'master' } }],
    ['/courses?level=nothing-matches-this', CoursesPage, { searchParams: { level: 'phd', partner: slugs.partner } }],
    [`/universities/${slugs.partner}`, PartnerPage, { params: { slug: slugs.partner }, searchParams: {} }],
    ...slugs.courses.slice(0, 4).map((c): [string, (p: never) => unknown, Record<string, unknown>] => [`/courses/real/${c}`, CoursePage, { params: { partner: slugs.partner, course: c } }]),
    ['/pillars/3', PillarPage, { params: { n: '3' } }],
    ['/pages/<slug>', LegalPage, { params: { slug: more.legal } }],
    ['/search?q=none', routes(s)[routes(s).length - 1][1], { searchParams: { q: 'qqqqqqqqqq' } }],
    ['/search?q=course', routes(s)[routes(s).length - 1][1], { searchParams: { q: 'course' } }],
    ['/corporate/quote', QuotePage, { searchParams: {} }],
    ['/corporate/quote?error=...', QuotePage, { searchParams: { error: ['email', 'teamSize', 'topic'] } }],
    ['/corporate/quote?error=limit', QuotePage, { searchParams: { error: 'limit' } }],
    ['/corporate/quote?done=1', QuotePage, { searchParams: { done: '1' } }],
    ...['2', '3', '5'].flatMap((n): [string, (p: never) => unknown, Record<string, unknown>][] => [
      [`/notify/${n}`, NotifyPage, { params: { pillar: n }, searchParams: {} }],
      [`/notify/${n}?error=email`, NotifyPage, { params: { pillar: n }, searchParams: { error: ['email', 'isAdult'] } }],
      [`/notify/${n}?done=1`, NotifyPage, { params: { pillar: n }, searchParams: { done: '1' } }],
    ]),
    ...[ConfirmPage, UnsubscribePage].flatMap((Page, i): [string, (p: never) => unknown, Record<string, unknown>][] => [
      [`/notify/${['confirm', 'unsubscribe'][i]}?token`, Page, { searchParams: { token } }],
      [`/notify/${['confirm', 'unsubscribe'][i]}?done=1`, Page, { searchParams: { done: '1' } }],
      [`/notify/${['confirm', 'unsubscribe'][i]}?error=1`, Page, { searchParams: { error: '1' } }],
      [`/notify/${['confirm', 'unsubscribe'][i]} (no token)`, Page, { searchParams: {} }],
    ]),
  ]
  pages = await Promise.all(all.map(async ([path, Page, props]) => [path, await document(Page, props)] as [string, string]))
  pages.push(['404', await whole(<NotFound />)])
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

it('the check can fail: a page with no alt text, label, language, heading order or landmark is refused, tag by tag', async () => {
  const bad = await run('<!DOCTYPE html><html><head><title>t</title></head><body><img src="x.png"><input type="text"><a href="/x"></a><h1>a</h1><h4>b</h4></body></html>')
  expect(bad.violations.map((v) => v.id)).toEqual(expect.arrayContaining(['html-has-lang', 'image-alt', 'label', 'link-name', 'heading-order', 'region']))
})

it('every page type, in every state, with real-looking data, has no WCAG 2.2 A or AA violation and no best-practice one', async () => {
  expect(pages.length).toBeGreaterThan(50)
  const bad: string[] = []
  for (const [path, html] of pages) for (const v of (await run(html)).violations) bad.push(`${path}: ${v.id}: ${v.where}`)
  expect(bad).toEqual([])
})

it('the data is as real as claimed: long names, three scripts, a second page of courses, headings and lists in rich text', () => {
  const all = Object.fromEntries(pages)
  // 24 courses of this university, 20 to a page, by title: the 20 diplomas, then the four long and foreign titles.
  expect(all['/courses?partner=real&page=2']).toContain('Master of Science in Applied')
  expect(all['/courses?partner=real&page=2']).not.toContain('Higher Diploma in Subject 1 ')
  expect(all[`/universities/${slugs.partner}`]).toContain('École Supérieure')
  const course = (i: number) => all[`/courses/real/${slugs.courses[i]}`]
  for (const [i, w] of ['Máistreacht', '数据科学', 'ماجستير'].entries()) expect(course(i), w).toContain(w)
  expect(all['/pages/<slug>']).toMatch(/<h2>Before you travel<\/h2>[\s\S]*<ol>/)
  expect(all['/pages/<slug>']).toContain('href="mailto:hello@test.invalid"')
})

it('each page has one main and one h1 (so a screen reader user lands on the page, not the menu)', () => {
  for (const [path, html] of pages) {
    expect(html.match(/<main[ >]/g), `${path}: main`).toHaveLength(1)
    expect(html.match(/<h1[ >]/g), `${path}: h1`).toHaveLength(1)
  }
})

it('which WCAG 2.2 rules ran, and which could not: the target size rule is not decided without a real browser', async () => {
  // The only rule added in WCAG 2.2 that axe runs is `target-size` (2.5.8). It measures elements on screen, and
  // happy-dom has no layout, so it "passes" a button 8 pixels wide. Until a real browser runs the pages (the launch
  // pass by hand, or a later Playwright step), 2.5.8 is NOT covered by this test. If this canary starts failing, axe or
  // happy-dom learned to measure: then add a bad fixture for the rule and keep it.
  expect(axe.getRules(['wcag22aa']).map((r) => r.ruleId)).toEqual(['target-size'])
  const tiny = await run('<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><main><h1>x</h1><button style="width:8px;height:8px">b</button></main></body></html>')
  expect(tiny.violations.map((v) => v.id)).not.toContain('target-size')
  const ran = await run(pages[0][1])
  expect(ran.passed).toContain('target-size')
})

// Rules axe marks "needs review" because it cannot decide them without layout or a person: the launch pass by hand
// looks at these four. A new name in this list means a new thing nobody has looked at yet.
const FOR_A_PERSON = ['label-content-name-mismatch', 'landmark-one-main', 'link-in-text-block', 'page-has-heading-one']
it('what axe could not decide on its own is a short, known list for a person to look at at launch', async () => {
  const unsure = new Set<string>()
  for (const [, html] of pages) for (const id of (await run(html)).incomplete) unsure.add(id)
  expect([...unsure].filter((id) => !FOR_A_PERSON.includes(id))).toEqual([])
})
