import { sql } from '@payloadcms/db-postgres'
import type { Endpoint, PayloadRequest } from 'payload'
import { overLimit } from '../db/formRate'
import { clickPage, isSlug } from './rules'

// /go/<slug> (C4, T1-10, doc 06 4.1): count one click for the day, then forward to the address plus IEC's tag.
// No cookie, no address, no personal data. The browser asks /go/<slug>; next.config.mjs sends that here.
const BOT = /bot|crawl|spider|slurp|preview|fetch|monitor|headless|curl|wget/i
const home = () => new Response(null, { status: 302, headers: { Location: '/', 'Cache-Control': 'no-store' } })

// The stored tag is a query string such as "utm_source=iec". Only plain pairs are added.
const withTag = (target: string, tag: string | null | undefined): string | null => {
  if (!URL.canParse(target)) return null
  const url = new URL(target)
  if (url.protocol !== 'https:') return null // checked again here: a draft or an old row may hold anything
  for (const [key, value] of new URLSearchParams(tag ?? '')) if (/^[\w.-]{1,40}$/.test(key) && value.length <= 100) url.searchParams.append(key, value)
  return url.toString()
}

export const go = async (req: PayloadRequest): Promise<Response> => {
  const slug = req.routeParams?.slug
  if (!isSlug(slug)) return home()
  const { payload } = req
  // short-links are staff only, so the lookup skips access; what it reads is checked below.
  const link = (await payload.find({ collection: 'short-links', where: { slug: { equals: slug } }, limit: 1, depth: 0, overrideAccess: true })).docs[0]
  if (!link) return home()
  // A link tied to a course or partner that left the public site (archived or unpublished) goes nowhere. The same
  // reads give the link's own pages, the only dynamic pages a click may be recorded against (see clickPage).
  const read = async (collection: 'courses' | 'partners', id: unknown) => {
    if (typeof id !== 'string') return undefined
    const found = await payload.find({ collection, where: { id: { equals: id } }, limit: 1, depth: collection === 'courses' ? 1 : 0, select: { slug: true, partner: true, officialUrl: true } as never, overrideAccess: false })
    return (found.docs[0] ?? null) as { slug: string; partner?: unknown; officialUrl?: string | null } | null
  }
  const [course, partner] = [await read('courses', link.course), await read('partners', link.partner)]
  if (course === null || partner === null) return home()
  const coursePartner = course?.partner && typeof course.partner === 'object' ? (course.partner as { slug?: string }).slug : undefined
  const own = [
    ...(partner ? [`/universities/${partner.slug}`] : []),
    ...(course && coursePartner ? [`/universities/${coursePartner}`, `/courses/${coursePartner}/${course.slug}`] : []),
  ]
  // A link that belongs only to an Essentials item goes nowhere once that item is unpublished or archived.
  const items = (access: boolean) => payload.count({ collection: 'essentials', where: { shortLink: { equals: link.id } }, overrideAccess: access })
  // A link that has its own course or partner is judged by those (above); an Essentials item must not be able to switch it off.
  if (!link.course && !link.partner && (await items(true)).totalDocs > 0 && (await items(false)).totalDocs === 0) return home()
  // A course link follows the address on the course, which staff keep right, not its own copy from the day it was made.
  const target = withTag(link.kind === 'partner_course' && course ? (course.officialUrl ?? '') : link.targetUrl, link.urlTag)
  if (!target) return home()
  if (!BOT.test(req.headers.get('user-agent') ?? '')) {
    const page = clickPage(new URL(req.url ?? 'http://localhost').searchParams.get('from'), own)
    try {
      // More than 20 an hour from one visitor on one link are not real clicks: forwarded, not counted.
      if (!(await overLimit(req, `go:${link.id}`, { max: 20 })))
        await payload.db.drizzle.execute(sql`
          INSERT INTO click_daily (short_link_id, page_path, day, count)
          VALUES (${link.id}, ${page}, (now() AT TIME ZONE 'Europe/Dublin')::date, 1)
          ON CONFLICT (short_link_id, page_path, day) DO UPDATE SET count = click_daily.count + 1`)
    } catch {
      payload.logger.error('go: could not count a click') // never the values: the visitor still gets where they asked to go
    }
  }
  return new Response(null, { status: 302, headers: { Location: target, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' } })
}

export const goEndpoint: Endpoint = { path: '/go/:slug', method: 'get', handler: go }
