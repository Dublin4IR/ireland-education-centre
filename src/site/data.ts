import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'
import { getPayload, type CollectionSlug, type Where } from 'payload'
import { cached } from './versioned'
import { isSlug, type CourseFilter, type Level } from './rules'
import { text } from './text'

// Everything a visitor sees is read here: anonymous, with the collection's own access rules switched ON (the Local
// API skips them by default), and only the fields a page shows. Answers are plain JSON so they can be cached.

type Docs<T> = { docs: T[]; totalDocs: number; totalPages: number }
type Args = { where?: Where; select?: Record<string, unknown>; sort?: string; limit?: number; page?: number; depth?: number; pagination?: boolean }
// Payload's default is 10 rows, and a positive `limit` still cuts the list when pagination is off. Lists here are
// editorial and whole (every scholarship, every course in a sitemap), so the default is limit 0: all rows.
const read = async <T>(collection: CollectionSlug, args: Args): Promise<Docs<T>> =>
  (await getPayload({ config })).find({ collection, overrideAccess: false, depth: 0, limit: 0, ...args } as never) as never

export type Meta = { sourceUrl?: string | null; checkedOn?: string | null; reviewDue?: string | null }
const META = { sourceUrl: true, checkedOn: true, reviewDue: true }
export type Rich = unknown // Lexical JSON, drawn by richText.tsx

export type Pillar = { pillar: string; brandName: string }
export type Settings = { companyName?: string | null; legalForm?: string | null; companyNumber?: string | null; registeredOffice?: string | null; pillars: Pillar[]; trainingTopics?: string[] }
export const getSettings = cached('settings', async (): Promise<Settings> => {
  const s = await (await getPayload({ config })).findGlobal({
    slug: 'site-settings',
    overrideAccess: false,
    depth: 0,
    select: { companyName: true, legalForm: true, companyNumber: true, registeredOffice: true, pillars: true, trainingTopics: true },
  })
  return {
    companyName: s.companyName,
    legalForm: s.legalForm,
    companyNumber: s.companyNumber,
    registeredOffice: s.registeredOffice,
    pillars: (s.pillars ?? []).map((p) => ({ pillar: p.pillar, brandName: p.brandName })),
    trainingTopics: (s.trainingTopics ?? []).map((t) => t.label),
  }
})

export type PageDoc = { title: string; slug: string; lastUpdated: string; body: Rich }
// Every published legal page: the fixed ones first, in the fixed order, then any others by title.
export const getFooterPages = cached('footer-pages', async (): Promise<{ title: string; slug: string }[]> => {
  const rows = (await read<{ title: string; slug: string }>('pages', { sort: 'title', select: { title: true, slug: true } })).docs
  const rank = (slug: string) => (text.legalOrder.includes(slug) ? text.legalOrder.indexOf(slug) : text.legalOrder.length)
  return rows.sort((a, b) => rank(a.slug) - rank(b.slug))
})
const pageBySlug = cached('page', async (slug: string): Promise<PageDoc | null> =>
  (await read<PageDoc>('pages', { where: { slug: { equals: slug } }, limit: 1, depth: 1, select: { title: true, slug: true, lastUpdated: true, body: true } })).docs[0] ?? null,
)
// Checked against the list first: an invented address makes no query of its own and no cache entry.
export const getPage = async (slug: string) => ((await getFooterPages()).some((p) => p.slug === slug) ? pageBySlug(slug) : null)

export type PartnerCard = { id: string; name: string; slug: string; website?: string | null; logo?: { url: string; alt: string } | null }
type PartnerRow = Omit<PartnerCard, 'logo'> & { logo?: { url?: string | null; alt?: string | null } | string | null }
const card = (p: PartnerRow): PartnerCard => ({
  id: p.id,
  name: p.name,
  slug: p.slug,
  website: p.website,
  logo: p.logo && typeof p.logo === 'object' && p.logo.url ? { url: p.logo.url, alt: p.logo.alt ?? '' } : null,
})
const PARTNER_SELECT = { name: true, slug: true, website: true, logo: true }
export const getPartners = cached('partners', async () =>
  (await read<PartnerRow>('partners', { sort: 'name', depth: 1, select: PARTNER_SELECT })).docs.map(card),
)

export type CampusRow = { id: string; name: string; city?: string | null; county?: string | null; address?: string | null } & Meta
const partnerBySlug = cached('partner', async (slug: string) => {
  const partner = (await read<PartnerRow & Meta>('partners', { where: { slug: { equals: slug } }, limit: 1, depth: 1, select: { ...PARTNER_SELECT, ...META } })).docs[0]
  if (!partner) return null
  const campuses = (await read<CampusRow>('campuses', { where: { partner: { equals: partner.id } }, sort: 'name', select: { name: true, city: true, county: true, address: true, ...META } })).docs
  return { partner: { ...card(partner), sourceUrl: partner.sourceUrl, checkedOn: partner.checkedOn, reviewDue: partner.reviewDue }, campuses }
})
// Checked against the cached list of partners first (see getPage).
export const getPartner = async (slug: string) => ((await getPartners()).some((p) => p.slug === slug) ? partnerBySlug(slug) : null)

export const getCounts = cached('counts', async () => {
  const payload = await getPayload({ config })
  const count = (collection: 'partners' | 'campuses') => payload.count({ collection, overrideAccess: false }).then((r) => r.totalDocs)
  return { partners: await count('partners'), campuses: await count('campuses') }
})

// ---- courses ----
export type CourseCard = {
  id: string; title: string; slug: string; level: Level; duration?: string | null; mode?: string | null; visaStatus?: string | null
  partner: { name: string; slug: string }
  campuses: { name: string; city?: string | null }[] // where it is taught (public campuses only)
  officialUrl?: string | null
  go?: string | null // slug of its counted link (src/site/courseLink.ts)
} & Meta
export const PAGE_SIZE = 20
const COURSE_SELECT = { title: true, slug: true, level: true, duration: true, mode: true, visaStatus: true, partner: true, officialUrl: true, ...META }
type CourseRow = Omit<CourseCard, 'partner' | 'campuses' | 'go'> & { partner: string }

export type Listing = { courses: CourseCard[]; pages: number; page: number }
const noCourses = (page = 1): Listing => ({ courses: [], pages: 0, page })

// The page of courses a filter asks for. Nothing found is not kept (see versioned.ts): an invented filter or page number
// would make an entry that is never read again.
const listPage = cached('courses', async (f: Omit<CourseFilter, 'bad'>): Promise<Listing> => {
  const where: Where[] = []
  if (f.partner) {
    const p = (await read<{ id: string }>('partners', { where: { slug: { equals: f.partner } }, limit: 1, select: { slug: true } })).docs[0]
    if (!p) return noCourses(f.page)
    where.push({ partner: { equals: p.id } })
    // A campus must be a public campus of this partner. (The pages drop one that is not; this keeps the loader safe on its own.)
    if (f.campus) {
      const c = (await read<{ id: string }>('campuses', { where: { and: [{ id: { equals: f.campus } }, { partner: { equals: p.id } }] }, limit: 1, select: { name: true } })).docs[0]
      if (!c) return noCourses(f.page)
    }
  } else if (f.campus) {
    return noCourses(f.page) // a campus is only a filter inside one university
  }
  if (f.level) where.push({ level: { equals: f.level } })
  if (f.campus) {
    // Courses have no link to campuses; offerings do. One link per filter (shallowQueries), so the courses come in two steps.
    const offered = await read<{ course: string }>('offerings', { where: { campus: { equals: f.campus } }, select: { course: true }, pagination: false })
    const ids = [...new Set(offered.docs.map((o) => o.course))]
    if (!ids.length) return noCourses(f.page)
    where.push({ id: { in: ids } })
  }
  const found = await read<CourseRow>('courses', { where: { and: where }, sort: 'title', limit: PAGE_SIZE, page: f.page, select: COURSE_SELECT })
  const partners = await names(found.docs.map((c) => c.partner))
  const [campuses, links] = await Promise.all([campusesOf(found.docs.map((c) => c.id)), courseLinks(found.docs.map((c) => c.id))])
  return {
    courses: found.docs.flatMap((c) => (partners.get(c.partner) ? [{ ...c, partner: partners.get(c.partner)!, campuses: campuses.get(c.id) ?? [], go: links.get(c.id) ?? null }] : [])),
    pages: found.totalPages,
    page: f.page,
  }
}, (r) => r.courses.length === 0)

export const listCourses = async (f: Omit<CourseFilter, 'bad'>): Promise<Listing> => {
  if (f.partner && !(await getPartners()).some((p) => p.slug === f.partner)) return noCourses(f.page)
  const listing = await listPage(f)
  if (f.page === 1 || listing.courses.length) return listing
  // A page number past the end shows the last page, not an empty list. (Payload reports no total for a page past the
  // end, so page 1 says how many there are. Both are real pages of this filter; the made-up number is never a key.)
  const first = await listPage({ ...f, page: 1 })
  return first.pages > 1 ? listPage({ ...f, page: first.pages }) : first
}

// The public campuses each course is offered at: one query for the offerings of all the courses on the page and one
// for their campuses, not one per course. Offerings and campuses are read with the public access rules, so an
// unpublished or archived campus is left out.
const campusesOf = async (courseIds: string[]) => {
  const out = new Map<string, { name: string; city?: string | null }[]>()
  if (!courseIds.length) return out
  const offered = (await read<{ course: string; campus: string }>('offerings', { where: { course: { in: courseIds } }, select: { course: true, campus: true } })).docs
  const ids = [...new Set(offered.map((o) => o.campus))]
  const rows = ids.length ? (await read<{ id: string; name: string; city?: string | null }>('campuses', { where: { id: { in: ids } }, select: { name: true, city: true } })).docs : []
  const byId = new Map(rows.map((c) => [c.id, { name: c.name, city: c.city }]))
  for (const o of offered) {
    const c = byId.get(o.campus)
    const list = out.get(o.course) ?? []
    if (c && !list.some((x) => x.name === c.name && x.city === c.city)) out.set(o.course, [...list, c])
  }
  for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name))
  return out
}

const names = async (ids: string[]) => {
  const rows = ids.length ? (await read<{ id: string; name: string; slug: string }>('partners', { where: { id: { in: [...new Set(ids)] } }, select: { name: true, slug: true } })).docs : []
  return new Map(rows.map((p) => [p.id, { name: p.name, slug: p.slug }]))
}

// The counted links of these courses (oldest first, one each). short-links are staff only, so only the slug is read here.
const courseLinks = async (courseIds: string[]) => {
  const out = new Map<string, string>()
  if (!courseIds.length) return out
  const found = await (await getPayload({ config })).find({
    collection: 'short-links',
    where: { and: [{ course: { in: courseIds } }, { kind: { equals: 'partner_course' } }] },
    select: { slug: true, course: true },
    sort: 'createdAt',
    limit: 0,
    depth: 0,
    overrideAccess: true,
  })
  for (const l of found.docs) if (typeof l.course === 'string' && isSlug(l.slug) && !out.has(l.course)) out.set(l.course, l.slug)
  return out
}

export type OfferingRow = { id: string; campus: { name: string; city?: string | null } & Meta; intakeMonth: number; intakeYear: number; feeNonEuCents: number; feeEuCents?: number | null; applicationDeadline?: string | null } & Meta
export type CourseDoc = Omit<CourseCard, 'partner' | 'campuses'> & { partner: { name: string; slug: string } & Meta; subject?: string | null; visaListName?: string | null; offerings: OfferingRow[] }
const courseBySlugs = cached('course', async (partnerSlug: string, slug: string): Promise<CourseDoc | null> => {
  const partner = (await read<{ id: string; name: string; slug: string } & Meta>('partners', { where: { slug: { equals: partnerSlug } }, limit: 1, select: { name: true, slug: true, ...META } })).docs[0]
  if (!partner) return null
  const course = (await read<Omit<CourseRow, 'partner'> & { subject?: string; visaListName?: string }>('courses', {
    where: { and: [{ partner: { equals: partner.id } }, { slug: { equals: slug } }] },
    limit: 1,
    select: { ...COURSE_SELECT, subject: true, visaListName: true },
  })).docs[0]
  if (!course) return null
  const offered = (await read<Omit<OfferingRow, 'campus'> & { campus: string }>('offerings', {
    where: { course: { equals: course.id } },
    sort: 'intakeYear',
    select: { campus: true, intakeMonth: true, intakeYear: true, feeNonEuCents: true, feeEuCents: true, applicationDeadline: true, ...META },
  })).docs
  const campuses = offered.length ? (await read<{ id: string; name: string; city?: string | null } & Meta>('campuses', { where: { id: { in: [...new Set(offered.map((o) => o.campus))] } }, select: { name: true, city: true, ...META } })).docs : []
  const byId = new Map(campuses.map((c) => [c.id, c]))
  return {
    ...course,
    partner: { name: partner.name, slug: partner.slug, sourceUrl: partner.sourceUrl, checkedOn: partner.checkedOn, reviewDue: partner.reviewDue },
    go: (await courseLinks([course.id])).get(course.id) ?? null,
    offerings: offered
      .flatMap((o) => (byId.has(o.campus) ? [{ ...o, campus: byId.get(o.campus)! }] : []))
      .sort((a, b) => a.intakeYear - b.intakeYear || a.intakeMonth - b.intakeMonth),
  }
})
// The partner is checked against the cached list first (see getPage); a course that is not there is not kept either.
export const getCourse = async (partnerSlug: string, slug: string) => ((await getPartners()).some((p) => p.slug === partnerSlug) ? courseBySlugs(partnerSlug, slug) : null)

// ---- old addresses ----
// Who was the last one on the site with this address. Every version is kept (`drafts` in collections/facts.ts), so the old
// addresses are all there. A draft that waits with an old address does not count: until it is on the site, the old links lead on.
// It looks past the access rules and gives an id alone: `moved` reads that row back through them.
const ON_SITE = sql`version__status = 'published' AND version_archived_at IS NULL`
// A college that took the address of another has none of its courses, so the colleges are asked one after the other, the last one first.
const ownerOf = async (partnerSlug: string, courseSlug?: string): Promise<string | null> => {
  const colleges = sql`SELECT parent_id AS id, max(updated_at) AS last FROM _partners_v WHERE version_slug = ${partnerSlug} AND ${ON_SITE} GROUP BY parent_id`
  const { rows } = await (await getPayload({ config })).db.drizzle.execute<{ id: string }>(
    courseSlug === undefined
      ? sql`${colleges} ORDER BY last DESC LIMIT 1`
      : sql`SELECT parent_id AS id FROM _courses_v JOIN (${colleges}) college ON college.id = version_partner_id WHERE version_slug = ${courseSlug} AND ${ON_SITE} ORDER BY last DESC, updated_at DESC LIMIT 1`,
  )
  return rows[0]?.id ?? null
}
// Where a renamed college or course is now: a path of ours, or null, also when it is not on the site (the visitor is not
// told which). Asked only for an address that has no page, so a page that is there always wins.
// An invented address costs one index lookup and no cache entry.
export const moved = cached('moved', async (partnerSlug: string, courseSlug?: string): Promise<string | null> => {
  const id = await ownerOf(partnerSlug, courseSlug)
  if (!id) return null
  const row = courseSlug === undefined ? undefined : (await read<{ slug: string; partner: string }>('courses', { where: { id: { equals: id } }, limit: 1, select: { slug: true, partner: true } })).docs[0]
  if (courseSlug !== undefined && !row) return null
  const now = [...(await names([row?.partner ?? id])).values()][0]
  if (!now || (now.slug === partnerSlug && row?.slug === courseSlug)) return null // the second: published a moment ago, and a page must not lead to itself
  return row ? `/courses/${now.slug}/${row.slug}` : `/universities/${now.slug}`
})

// ---- other fact pages ----
export type ScholarshipRow = { id: string; title: string; giver: string; amountText?: string | null; whoCanApply?: string | null; deadline?: string | null; partner?: string | null } & Meta
export const getScholarships = cached('scholarships', async () =>
  (await read<ScholarshipRow>('scholarships', { sort: 'title', select: { title: true, giver: true, amountText: true, whoCanApply: true, deadline: true, partner: true, ...META } })).docs,
)

export type EssentialRow = { id: string; category: string; provider: string; disclosureText?: string | null; go?: string | null } & Meta
export const getEssentials = cached('essentials', async (): Promise<EssentialRow[]> => {
  const rows = (await read<Omit<EssentialRow, 'go'> & { shortLink?: string | null }>('essentials', { sort: 'provider', select: { category: true, provider: true, disclosureText: true, shortLink: true, ...META } })).docs
  // short-links are staff only; the page needs one thing from them, the slug that /go/ answers to.
  const ids = rows.flatMap((r) => (r.shortLink ? [r.shortLink] : []))
  const slugs = new Map<string, string>()
  if (ids.length) {
    const found = await (await getPayload({ config })).find({ collection: 'short-links', where: { id: { in: ids } }, select: { slug: true }, depth: 0, limit: ids.length, overrideAccess: true })
    for (const l of found.docs) slugs.set(l.id, l.slug)
  }
  return rows.map(({ shortLink, ...r }) => ({ ...r, go: shortLink && isSlug(slugs.get(shortLink)) ? slugs.get(shortLink)! : null }))
})

export type VisaStepRow = { id: string; stepOrder: number; title: string; text: Rich; officialUrl?: string | null } & Meta
export const getVisaSteps = cached('visa-steps', async () =>
  (await read<VisaStepRow>('visa-steps', { sort: 'stepOrder', depth: 1, select: { stepOrder: true, title: true, text: true, officialUrl: true, ...META } })).docs,
)

export type GuideRow = { id: string; title: string; slug: string; body: Rich } & Meta
export const getGuide = cached('guide', async () => (await read<GuideRow>('guide-pages', { depth: 1, select: { title: true, slug: true, body: true, ...META } })).docs)

export type CostRow = { id: string; area: string; category: string; accommodationType?: string | null; amountCents: number; period: 'week' | 'month' | 'year' } & Meta
export const getCostFigures = cached('cost-figures', async () =>
  (await read<CostRow>('cost-figures', { select: { area: true, category: true, accommodationType: true, amountCents: true, period: true, ...META } })).docs,
)

// For sitemap.xml: every address a visitor can reach, from stored rows only.
export const getSitemapRows = cached('sitemap', async () => {
  const [partners, courses, pages] = await Promise.all([
    read<{ slug: string }>('partners', { select: { slug: true }, pagination: false }),
    read<{ slug: string; partner: string }>('courses', { select: { slug: true, partner: true }, pagination: false }),
    read<{ slug: string }>('pages', { select: { slug: true }, pagination: false }),
  ])
  const slugs = new Map((await names(courses.docs.map((c) => c.partner))).entries())
  return {
    partners: partners.docs.map((p) => p.slug),
    courses: courses.docs.flatMap((c) => (slugs.has(c.partner) ? [`${slugs.get(c.partner)!.slug}/${c.slug}`] : [])),
    pages: pages.docs.map((p) => p.slug),
  }
})
