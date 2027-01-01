import type { ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Payload } from 'payload'
import Layout from '../src/app/(frontend)/(site)/layout'
import CalculatorPage from '../src/app/(frontend)/(site)/calculator/page'
import CoursePage from '../src/app/(frontend)/(site)/courses/[partner]/[course]/page'
import CoursesPage from '../src/app/(frontend)/(site)/courses/page'
import EssentialsPage from '../src/app/(frontend)/(site)/essentials/page'
import GuidePage from '../src/app/(frontend)/(site)/guide/page'
import HomePage from '../src/app/(frontend)/(site)/page'
import NotFound from '../src/app/(frontend)/(site)/not-found'
import LegalPage from '../src/app/(frontend)/(site)/pages/[slug]/page'
import PillarPage from '../src/app/(frontend)/(site)/pillars/[n]/page'
import ScholarshipsPage from '../src/app/(frontend)/(site)/scholarships/page'
import SearchPage from '../src/app/(frontend)/(site)/search/page'
import PartnerPage from '../src/app/(frontend)/(site)/universities/[slug]/page'
import PartnersPage from '../src/app/(frontend)/(site)/universities/page'
import VisaPage from '../src/app/(frontend)/(site)/visa/page'
import { type Doc, op, publish, rich, uid } from './facts.helpers'
import { Browser } from './http'

// A made-up word the full-text search keeps whole, so a test can look for exactly one row.
export const word = () => 'zq' + [...crypto.randomUUID().replace(/[^a-f]/g, '')].join('').padEnd(10, 'k').slice(0, 10)

const SOURCE = { sourceUrl: 'https://source.test.invalid/fact', checkedOn: '2026-12-01T12:00:00.000Z' }
type Data = Record<string, unknown>
export const make = (payload: Payload, collection: string, data: Data, draft = false) =>
  op(payload, 'create', collection, { ...SOURCE, ...data, ...(draft ? {} : { _status: 'published' }) }, { draft })

export type Seed = Awaited<ReturnType<typeof seed>>
// One of everything the public may see (`live`), and one of every way a row can be hidden (`hidden`: draft, archived,
// of an archived partner, of an unpublished partner). Each title is its own made-up word.
export const seed = async (payload: Payload) => {
  const live = { partner: word(), course: word(), scholarship: word(), guide: word(), campus: word() }
  const slug = (w: string) => `s-${w}`
  const partner = await make(payload, 'partners', { name: `Uni ${live.partner}`, slug: slug(live.partner), website: 'https://uni.test.invalid', agreementNote: 'SECRET-NOTE' })
  const campus = await make(payload, 'campuses', { partner: partner.id, name: `Campus ${live.campus}`, city: 'Testville' })
  const course = await make(payload, 'courses', {
    partner: partner.id, title: `Course ${live.course}`, slug: slug(live.course), level: 'master', officialUrl: 'https://uni.test.invalid/course', subject: 'Data', visaStatus: 'on_list', visaListName: 'Test list', duration: '1 year',
  })
  const offering = await make(payload, 'offerings', { course: course.id, campus: campus.id, intakeMonth: 9, intakeYear: 2027, feeNonEuCents: 1250000 })
  const scholarship = await make(payload, 'scholarships', { title: `Award ${live.scholarship}`, giver: 'partner', partner: partner.id })
  const guide = await make(payload, 'guide-pages', { title: `Guide ${live.guide}`, slug: slug(live.guide), body: rich() })
  const hidden = { draftCourse: word(), archivedCourse: word(), archivedPartner: word(), draftPartner: word(), draftScholarship: word(), draftGuide: word(), archivedPartnerScholarship: word(), draftCampus: word() }
  const ARCHIVED = '2026-12-02T12:00:00.000Z'
  // an unpublished campus with an offering of the live course: the campus and its offering must not be shown
  const draftCampus = await make(payload, 'campuses', { partner: partner.id, name: `Campus ${hidden.draftCampus}`, city: 'Hiddenville' }, true)
  await make(payload, 'offerings', { course: course.id, campus: draftCampus.id, intakeMonth: 5, intakeYear: 2027, feeNonEuCents: 777700 })
  const course_ = (p: Doc, w: string, extra: Data = {}, draft = false) =>
    make(payload, 'courses', { partner: p.id, title: `Course ${w}`, slug: slug(w), level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://uni.test.invalid/c', ...extra }, draft)
  await course_(partner, hidden.draftCourse, {}, true)
  await course_(partner, hidden.archivedCourse, { archivedAt: ARCHIVED })
  const archived = await make(payload, 'partners', { name: `Uni ${hidden.archivedPartner}`, slug: slug(hidden.archivedPartner), website: 'https://a.test.invalid', archivedAt: ARCHIVED })
  await course_(archived, hidden.archivedPartner)
  await make(payload, 'scholarships', { title: `Award ${hidden.archivedPartnerScholarship}`, giver: 'partner', partner: archived.id })
  const draftPartner = await make(payload, 'partners', { name: `Uni ${hidden.draftPartner}`, slug: slug(hidden.draftPartner), website: 'https://d.test.invalid' }, true)
  await course_(draftPartner, hidden.draftPartner)
  await make(payload, 'scholarships', { title: `Award ${hidden.draftScholarship}`, giver: 'government' }, true)
  await make(payload, 'guide-pages', { title: `Guide ${hidden.draftGuide}`, slug: slug(hidden.draftGuide), body: rich() }, true)
  return { live, hidden, ids: { partner: partner.id, campus: campus.id, course: course.id, offering: offering.id, scholarship: scholarship.id, guide: guide.id }, slug, SOURCE, uid }
}

export const html = (element: ReactElement) => renderToStaticMarkup(element)
type Props = { params?: Data; searchParams?: Data }
// A page as the visitor gets it: the real page function, inside the real layout, as a whole document. The search page reads
// the visitor's address from the request, so a file that opens it needs the next/headers mock of test/http.ts.
export const document = async (Page: (p: never) => unknown, props: Props = {}, visitor = new Browser()) => {
  const body = (await visitor.visit(() => Page({ params: Promise.resolve(props.params ?? {}), searchParams: Promise.resolve(props.searchParams ?? {}) } as never))) as ReactElement
  return whole(body, visitor)
}
// The document the visitor gets: the root layout is just html and body, the site layout adds the menu and footer.
export const whole = async (view: ReactElement, visitor = new Browser()) => '<!DOCTYPE html><html lang="en"><body>' + html(await visitor.visit(() => Layout({ children: view }))) + '</body></html>'

// Every public page of the site, with what it needs from the seed.
export const routes = (s: Seed): [string, (p: never) => unknown, Props][] => [
  ['/', HomePage, {}],
  ['/universities', PartnersPage, {}],
  [`/universities/${s.slug(s.live.partner)}`, PartnerPage, { params: { slug: s.slug(s.live.partner) }, searchParams: {} }],
  ['/courses', CoursesPage, { searchParams: {} }],
  [`/courses?partner=${s.slug(s.live.partner)}&level=master`, CoursesPage, { searchParams: { partner: s.slug(s.live.partner), level: 'master' } }],
  [`/courses/${s.slug(s.live.partner)}/${s.slug(s.live.course)}`, CoursePage, { params: { partner: s.slug(s.live.partner), course: s.slug(s.live.course) } }],
  ['/scholarships', ScholarshipsPage, {}],
  ['/essentials', EssentialsPage, {}],
  ['/visa', VisaPage, {}],
  ['/guide', GuidePage, {}],
  ['/calculator', CalculatorPage, {}],
  ['/pillars/1', PillarPage, { params: { n: '1' } }],
  ['/pillars/2', PillarPage, { params: { n: '2' } }],
  ['/pillars/4', PillarPage, { params: { n: '4' } }],
  ['/pillars/5', PillarPage, { params: { n: '5' } }],
  ['/search', SearchPage, { searchParams: {} }],
  [`/search?q=${s.live.course}`, SearchPage, { searchParams: { q: s.live.course } }],
]
export { CoursePage, CoursesPage, EssentialsPage, GuidePage, HomePage, NotFound, LegalPage, PartnerPage, PartnersPage, PillarPage, ScholarshipsPage, SearchPage }

// The menu and footer need settings. They are saved for the test and put back afterwards (the database is shared).
export const withSettings = async (payload: Payload) => {
  const before = (await payload.findGlobal({ slug: 'site-settings', depth: 0 })) as unknown as Data
  const pick = (d: Data) => ({ companyName: d.companyName ?? null, legalForm: d.legalForm ?? null, companyNumber: d.companyNumber ?? null, registeredOffice: d.registeredOffice ?? null, pillars: d.pillars ?? [] })
  await payload.updateGlobal({
    slug: 'site-settings',
    data: {
      companyName: 'Test Company',
      legalForm: 'Test Limited',
      companyNumber: '000000',
      registeredOffice: '1 Test Street, Testville',
      pillars: [['1', 'Global'], ['5', 'Digital'], ['4', 'Corporate'], ['2', 'Academy'], ['3', 'Languages']].map(([pillar, brandName]) => ({ pillar, brandName })),
    } as never,
  })
  return () => payload.updateGlobal({ slug: 'site-settings', data: pick(before) as never }).then(() => undefined)
}

// Content for the pages that are empty after `seed`: a counted link, an Essentials item, a visa step, a legal page and cost figures.
export const seedMore = async (payload: Payload) => {
  const mk = (collection: string, data: Data) => make(payload, collection, data)
  const key = word()
  const link = await op(payload, 'create', 'short-links', { slug: `go-${key}`, targetUrl: 'https://bank.test.invalid/start', kind: 'essentials', urlTag: 'utm_source=iec' })
  await mk('essentials', { category: 'bank', provider: `Bank ${key}`, shortLink: link.id, disclosureText: 'No pay from this partner.' })
  await publish(payload, 'visa-steps', { title: `Step ${key}`, officialUrl: 'https://gov.test.invalid/visa' })
  const legal = await op(payload, 'create', 'pages', { title: `Privacy ${key}`, slug: `privacy-${key}`, body: rich(), lastUpdated: '2026-12-01T12:00:00.000Z', _status: 'published' })
  const cost = (area: string, category: string, amountCents: number, period: string, accommodationType?: string) =>
    mk('cost-figures', { area, category, amountCents, period, ...(accommodationType ? { accommodationType } : {}) })
  for (const area of ['dublin', 'rest_of_ireland']) {
    for (const t of ['shared_room', 'own_room', 'student_residence']) await cost(area, 'rent', 80000, 'month', t)
    await cost(area, 'food', 20000, 'month')
    await cost(area, 'transport', 1000, 'week')
    await cost(area, 'utilities', 6000, 'month')
    await cost(area, 'phone', 20000, 'year')
    await cost(area, 'insurance', 70000, 'year')
  }
  return { key, link: link.id as string, legal: legal.slug as string }
}
