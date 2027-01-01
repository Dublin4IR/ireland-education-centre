import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import robots from '../src/app/robots'
import { siteUrl } from '../src/siteUrl'
import { allowed } from './robots.helpers'
import { CostCalculator } from '../src/site/CostCalculator'
import { estimate, monthly } from '../src/site/cost'
import type { CostRow } from '../src/site/data'
import { RichText, linkTarget } from '../src/site/richText'
import { cleanQuery, clickPage, isOverdue, parseCourseFilter, safeHref } from '../src/site/rules'
import { text } from '../src/site/text'
import { CourseView, CalculatorView, PillarView, SearchView } from '../src/site/views'

describe('course filter values', () => {
  it('keeps good values', () => {
    expect(parseCourseFilter({ partner: 'ul', level: 'master', campus: '0b9c8f3e-1d6a-4a4b-9a77-2f3a4b5c6d7e', page: '3' })).toEqual({
      partner: 'ul', level: 'master', campus: '0b9c8f3e-1d6a-4a4b-9a77-2f3a4b5c6d7e', page: 3, bad: false,
    })
    expect(parseCourseFilter({ partner: '', level: '' })).toEqual({ page: 1, bad: false })
  })
  it.each([{ level: 'phd' }, { level: ['master', 'master'] }, { partner: 'A B' }, { partner: 'x'.repeat(101) }, { campus: '1' }, { partner: 'a\0' }, { level: '__proto__' }])('refuses %j', (q) => {
    expect(parseCourseFilter(q).bad).toBe(true)
  })
  it.each(['0', '-1', '1.5', 'abc', '99999', '1e3', ' 2', '2\0'])('page %j becomes 1 or a plain whole number', (page) => {
    expect(parseCourseFilter({ page }).page).toBeGreaterThanOrEqual(1)
    expect(Number.isInteger(parseCourseFilter({ page }).page)).toBe(true)
  })
})

describe('what a counted link may say about its page', () => {
  it.each(['/', '/courses', '/universities', '/pillars/4', '/essentials', '/scholarships', '/guide', '/visa', '/search', '/calculator'])('keeps the fixed page %s', (p) => expect(clickPage(p)).toBe(p))
  it('keeps the link\'s own course and partner page, and no other', () => {
    const own = ['/courses/uni/msc-data', '/universities/uni']
    for (const p of own) expect(clickPage(p, own)).toBe(p)
    for (const p of ['/courses/uni/other', '/courses/john-smith/born-1999-x', '/universities/other']) expect(clickPage(p, own), p).toBe('')
    expect(clickPage('/courses/uni/msc-data')).toBe('')
  })
  it.each(['https://evil.test/', '/courses?email=a@b.c', '/other', 'javascript:1', '//x', '/courses/a/b/c', '/pillars/9', 'a@b.c', '/courses/' + 'a'.repeat(300), undefined, ['/'], 5, '/courses/UPPER', '/courses/', '/pillars/1/'])('drops %j', (p) =>
    expect(clickPage(p, ['/courses/uni/msc-data'])).toBe(''))
})

it('links go out only as https', () => {
  expect(safeHref('https://a.test/x?y=1')).toBe('https://a.test/x?y=1')
  for (const bad of ['javascript:alert(1)', 'http://a.test', 'https://', 'https://a b', '//a.test', '', null, undefined, 'data:text/html,x']) expect(safeHref(bad), String(bad)).toBeUndefined()
})

it('a fact is overdue only after its review date', () => {
  const now = new Date('2026-12-17T12:00:00Z')
  expect(isOverdue('2026-12-16T00:00:00Z', now)).toBe(true)
  expect(isOverdue('2026-12-18T00:00:00Z', now)).toBe(false)
  expect([null, undefined, '', 'not a date'].map((d) => isOverdue(d, now))).toEqual([false, false, false, false])
})

it('a search is trimmed, plain and short', () => {
  expect(cleanQuery('  data   science ')).toBe('data science')
  expect(cleanQuery('a\0b\nc')).toBe('a b c')
  for (const bad of ['', '   ', 'x'.repeat(101), undefined, ['a'], 7]) expect(cleanQuery(bad)).toBeNull()
})

describe('the cost calculator', () => {
  const f = (category: string, amountCents: number, period: CostRow['period'] = 'month', more: Partial<CostRow> = {}): CostRow => ({
    id: crypto.randomUUID(), area: 'dublin', category, amountCents, period, checkedOn: '2026-12-01T12:00:00.000Z', ...more,
  })
  const all = [f('rent', 80000, 'month', { accommodationType: 'shared_room' }), f('rent', 120000, 'month', { accommodationType: 'own_room' }), f('food', 20000), f('transport', 1000, 'week'), f('utilities', 6000), f('phone', 24000, 'year'), f('insurance', 60000, 'year')]
  const choice = { area: 'dublin', accommodationType: 'shared_room', insurance: false }

  it('turns a week or a year into a month', () => {
    expect(monthly({ amountCents: 1200, period: 'week' })).toBe(5200)
    expect(monthly({ amountCents: 24000, period: 'year' })).toBe(2000)
  })
  it('adds the chosen rent, the other costs and, when ticked, insurance', () => {
    expect(estimate(all, choice)).toMatchObject({ monthlyCents: 80000 + 20000 + 4333 + 6000 + 2000, incomplete: false })
    expect(estimate(all, { ...choice, accommodationType: 'own_room' }).monthlyCents).toBe(120000 + 20000 + 4333 + 6000 + 2000)
    expect(estimate(all, { ...choice, insurance: true }).monthlyCents).toBe(80000 + 20000 + 4333 + 6000 + 2000 + 5000)
  })
  it('never counts a missing figure as zero or makes one up', () => {
    const noFood = estimate(all.filter((x) => x.category !== 'food'), choice)
    expect(noFood.incomplete).toBe(true)
    expect(noFood.lines.find((l) => l.category === 'food')).toEqual({ category: 'food', figure: null, monthlyCents: null, yearlyCents: null })
    expect(estimate(all, { ...choice, area: 'rest_of_ireland' }).incomplete).toBe(true) // nothing stored for that area
    expect(estimate([], choice)).toMatchObject({ monthlyCents: null, yearlyCents: null, incomplete: true }) // no figures: no total at all, not 0
    expect(estimate(all, { ...choice, area: 'rest_of_ireland' })).toMatchObject({ monthlyCents: null, yearlyCents: null })
    expect(estimate(all.filter((x) => x.category !== 'insurance'), { ...choice, insurance: true }).incomplete).toBe(true)
  })
  it('lists and adds every "other" figure, not only one', () => {
    const [a, b] = [f('other', 5000, 'month'), f('other', 12000, 'year')]
    const r = estimate([...all, a, b], choice)
    expect(r.lines.filter((l) => l.category === 'other').map((l) => l.figure)).toEqual([a, b])
    expect(r.monthlyCents).toBe(estimate(all, choice).monthlyCents! + 5000 + 1000)
  })
  it('rounds once, at the end: the year is the exact sum, not twelve rounded months', () => {
    const one = [f('rent', 100, 'week', { accommodationType: 'shared_room' })] // 52 weeks: 5,200 cents; a rounded month is 433 and 12 of them is 5,196
    const r = estimate(one, choice)
    expect(r.yearlyCents).toBe(5200)
    expect(r.monthlyCents).toBe(433)
    const many = [f('rent', 3333, 'week', { accommodationType: 'shared_room' }), f('food', 1111, 'week'), f('transport', 777, 'week'), f('utilities', 999, 'year'), f('phone', 1, 'week')]
    expect(estimate(many, choice).yearlyCents).toBe(3333 * 52 + 1111 * 52 + 777 * 52 + 999 + 52)
  })
  it('shows no total, and no zero, when the area has no figures', () => {
    const page = renderToStaticMarkup(<CostCalculator figures={[]} />)
    expect(page).toContain('no figures for this area')
    expect(page).not.toMatch(/Total/)
    expect(page).not.toContain('€0.00')
  })
  // D-250: no figure for a shared room today. Row 26: the first total a visitor sees must not miss the rent.
  const opensOn = (figures: CostRow[]) => /<option value="(\w+)" selected="">(?:Shared|Own|Student)/.exec(renderToStaticMarkup(<CostCalculator figures={figures} />))?.[1]
  it('opens on the first kind of room that has a figure in that area', () => {
    const noShared = all.filter((x) => x.accommodationType !== 'shared_room')
    expect(opensOn(noShared)).toBe('own_room')
    expect(renderToStaticMarkup(<CostCalculator figures={noShared} />)).not.toContain(text.calculator.incomplete)
    expect(opensOn([...noShared, f('rent', 1, 'month', { accommodationType: 'shared_room', area: 'rest_of_ireland' })]), 'a figure of another area').toBe('own_room')
    expect(opensOn(all), 'once staff add the figure').toBe('shared_room')
    expect(opensOn(all.filter((x) => x.category !== 'rent')), 'no rent at all').toBe('shared_room')
  })
  it('the health insurance figure is called a university estimate (D-250)', () => {
    expect(text.calculator.categories.insurance).toBe('Health insurance (university estimate)')
  })
  it('without scripts the page says why the boxes do not work', () => {
    expect(renderToStaticMarkup(<CalculatorView figures={all} />)).toContain(`<noscript><p>${text.calculator.noScript}</p>`)
    expect(renderToStaticMarkup(<CalculatorView figures={[]} />)).not.toContain(text.calculator.noScript)
  })
  it('uses the most recently checked of two figures for one thing', () => {
    const newer = f('food', 30000, 'month', { checkedOn: '2026-12-10T12:00:00.000Z' })
    expect(estimate([...all, newer], choice).lines.find((l) => l.category === 'food')?.figure).toBe(newer)
  })
})

describe('rich text', () => {
  const doc = (...children: object[]) => ({ root: { type: 'root', children } })
  const para = (...children: object[]) => ({ type: 'paragraph', children })
  const t = (text: string, format = 0) => ({ type: 'text', text, format })
  const a = (url: string, linkType = 'custom') => ({ type: 'link', fields: { url, linkType }, children: [t('go')] })

  it('draws text, bold, italic, headings and lists', () => {
    const out = renderToStaticMarkup(<RichText body={doc({ type: 'heading', tag: 'h2', children: [t('H')] }, para(t('b', 1), t('i', 2)), { type: 'list', listType: 'number', children: [{ type: 'listitem', children: [t('x')] }] })} />)
    expect(out).toBe('<div><h2>H</h2><p><strong>b</strong><em>i</em></p><ol><li>x</li></ol></div>')
  })
  it('never draws a heading above h2, whatever the stored tag says', () => {
    expect(renderToStaticMarkup(<RichText body={doc({ type: 'heading', tag: 'h1', children: [t('H')] })} />)).toBe('<div><h2>H</h2></div>')
  })
  it('escapes markup in text', () => {
    const out = renderToStaticMarkup(<RichText body={doc(para(t('<script>alert(1)</script>')))} />)
    expect(out).not.toContain('<script>')
    expect(out).toContain('&lt;script&gt;')
  })
  it.each(['https://a.test/x', 'mailto:a@b.test', 'tel:+353-1-0', '/pages/privacy', '#costs'])('keeps the link %s', (url) => expect(linkTarget(a(url))).toBe(url))
  it.each(['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:1', 'data:text/html,x', 'http://a.test', '//evil.test', '/\\evil.test', 'vbscript:x', ''])('drops the link %j but keeps its words', (url) => {
    expect(linkTarget(a(url))).toBeUndefined()
    const out = renderToStaticMarkup(<RichText body={doc(para(a(url)))} />)
    expect(out).toBe('<div><p>go</p></div>')
  })
  it('turns a link to another page into that page, and drops one it cannot name', () => {
    const to = (relationTo: string, value: unknown) => linkTarget({ fields: { linkType: 'internal', doc: { relationTo, value } } })
    expect(to('pages', { slug: 'privacy' })).toBe('/pages/privacy')
    expect(to('guide-pages', { slug: 'costs' })).toBe('/guide#costs')
    for (const bad of [to('pages', 'some-id'), to('pages', { slug: '../x' }), to('users', { slug: 'a' }), to('pages', null)]) expect(bad).toBeUndefined()
  })
  it('takes any junk without an error', () => {
    for (const body of [null, undefined, 'x', 5, {}, { root: null }, { root: { children: 'x' } }, doc({ type: 'unknown', children: [t('kept')] })]) expect(() => renderToStaticMarkup(<RichText body={body} />)).not.toThrow()
    expect(renderToStaticMarkup(<RichText body={doc({ type: 'unknown', children: [t('kept')] })} />)).toBe('<div>kept</div>')
  })
})

describe('what the course page says about the official lists', () => {
  const course = (visaStatus: string | null, visaListName?: string) => ({ id: '1', title: 'C', slug: 'c', level: 'master' as const, visaStatus, visaListName, partner: { name: 'P', slug: 'p' }, offerings: [] })
  it.each(['on_list', 'not_on_list', 'adviser_checks', null])('%s: what the lists are, where that is from, and the visa page', (status) => {
    const page = renderToStaticMarkup(<CourseView course={course(status)} apply={false} now={new Date('2027-01-02')} />)
    expect(page).toContain(text.courses.visaLists)
    expect(page).toContain('href="https://www.qqi.ie/check-eligible-courses-for-study-visas"')
    expect(page).toContain('2027-01-01')
    expect(page).toContain(`<a href="/visa">${text.guide.visaLink}</a>`)
    expect(page).not.toContain(text.beingRechecked)
    expect(page).not.toContain(text.courses.visaListName)
  })
  it('says what the name of the list is, and that the rule is being rechecked once it is old', () => {
    const page = renderToStaticMarkup(<CourseView course={course('on_list', 'List <b>A')} apply={false} now={new Date('2027-06-01')} />)
    expect(page).toContain(`${text.courses.visaListName}: List &lt;b&gt;A`)
    expect(page).toContain(text.beingRechecked)
  })
})

describe('the training topics on the page of pillar 4', () => {
  const show = (pillar: string, topics?: string[]) => renderToStaticMarkup(<PillarView pillar={{ pillar, brandName: 'B' }} topics={topics} />)
  it('lists what staff typed, escaped; with none the page is as before; no other pillar shows them', () => {
    expect(show('4', ['Data', '<i>x'])).toContain(`<h2>${text.pillarTopics}</h2><ul><li>Data</li><li>&lt;i&gt;x</li></ul>`)
    expect(show('4', [])).toBe(show('4'))
    expect(show('4')).not.toContain(text.pillarTopics)
    expect(show('5', ['Data'])).not.toContain('Data')
  })
})

it('the search page says when there is more than it shows', () => {
  const hits = [{ kind: 'scholarships', title: 'A', href: '/scholarships#1' }]
  expect(renderToStaticMarkup(<SearchView q="x" hits={hits} more />)).toContain(text.search.more)
  expect(renderToStaticMarkup(<SearchView q="x" hits={hits} />)).not.toContain(text.search.more)
})

it('every pillar has its own line of text', () => {
  for (const n of ['1', '2', '3', '4', '5']) expect(text.pillar[n]).toBeTruthy()
})

describe('robots.txt', () => {
  const { rules, sitemap } = robots()
  const all = rules as { allow: string[]; disallow: string[] }
  it('names one sitemap, on the site\'s own address', () => expect(sitemap).toBe(`${siteUrl}/sitemap.xml`))
  it.each(['/', '/courses', '/search', '/api/media/file/logo.png', '/account', '/account/sign-in', '/admin', '/admin/login'])('may open %s', (p) => expect(allowed(all, p)).toBe(true))
  it.each(['/api/users/me', '/api/search?q=a', '/api/media', '/go/x', '/search?q=a', '/search?page=2'])('may not open %s', (p) => expect(allowed(all, p)).toBe(false))
  // A crawler must be able to open these to see their noindex.
  it('does not list the account or admin pages', () => expect([...all.allow, ...all.disallow].filter((r) => /account|admin/.test(r))).toEqual([]))
})
