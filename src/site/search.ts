import { sql } from '@payloadcms/db-postgres'
import type { Endpoint, Payload, PayloadRequest } from 'payload'
import { tooMany } from '../accounts/endpoints'
import { overLimit } from '../db/formRate'
import { cleanQuery } from './rules'
import type { Hit } from './views'

// D-180: Postgres full-text search over the stored columns (site/tables.ts), through one query of our own.
// Payload cannot run that query, so it does not check who may see a row. Two guards instead: the SQL names the same
// visibility the collections' access rules do, and every id it returns is then read back through the real rules
// (overrideAccess: false), so a row the rules hide can never be shown, whatever the SQL says.
const LIMIT = 30

export const search = async (payload: Payload, q: string): Promise<Hit[]> => {
  const { rows } = await payload.db.drizzle.execute<{ kind: string; id: string }>(sql`
    WITH q AS (SELECT websearch_to_tsquery('english', ${q}) AS query)
    SELECT kind, id FROM (
      SELECT 'partners' AS kind, id, ts_rank(search, query) AS rank FROM partners, q
        WHERE search @@ query AND _status = 'published' AND archived_at IS NULL
      UNION ALL
      SELECT 'courses', c.id, ts_rank(c.search, query) FROM courses c, q
        WHERE c.search @@ query AND c._status = 'published' AND c.archived_at IS NULL
          AND EXISTS (SELECT 1 FROM partners p WHERE p.id = c.partner_id AND p._status = 'published' AND p.archived_at IS NULL)
      UNION ALL
      SELECT 'scholarships', id, ts_rank(search, query) FROM scholarships, q
        WHERE search @@ query AND _status = 'published'
      UNION ALL
      SELECT 'guide-pages', id, ts_rank(search, query) FROM guide_pages, q
        WHERE search @@ query AND _status = 'published'
    ) r ORDER BY rank DESC, id LIMIT ${LIMIT}`)
  const ids = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.id)
  const read = async <T>(collection: 'partners' | 'courses' | 'scholarships' | 'guide-pages', select: Record<string, true>): Promise<T[]> => {
    const found = ids(collection)
    return found.length ? ((await payload.find({ collection, where: { id: { in: found } }, select, limit: LIMIT, depth: 0, overrideAccess: false })).docs as T[]) : []
  }
  const [partners, courses, scholarships, guides] = await Promise.all([
    read<{ id: string; name: string; slug: string }>('partners', { name: true, slug: true }),
    read<{ id: string; title: string; slug: string; partner: string }>('courses', { title: true, slug: true, partner: true }),
    read<{ id: string; title: string }>('scholarships', { title: true }),
    read<{ id: string; title: string; slug: string }>('guide-pages', { title: true, slug: true }),
  ])
  const owners = courses.length
    ? (await payload.find({ collection: 'partners', where: { id: { in: [...new Set(courses.map((c) => c.partner))] } }, select: { slug: true }, limit: LIMIT, depth: 0, overrideAccess: false })).docs
    : []
  const slugOf = new Map(owners.map((p) => [p.id, p.slug]))
  const hits = new Map<string, Hit>()
  for (const p of partners) hits.set(p.id, { kind: 'partners', title: p.name, href: `/universities/${p.slug}` })
  for (const c of courses) if (slugOf.has(c.partner)) hits.set(c.id, { kind: 'courses', title: c.title, href: `/courses/${slugOf.get(c.partner)}/${c.slug}` })
  for (const s of scholarships) hits.set(s.id, { kind: 'scholarships', title: s.title, href: '/scholarships' })
  for (const g of guides) hits.set(g.id, { kind: 'guide-pages', title: g.title, href: `/guide#${g.slug}` })
  return rows.flatMap((r) => hits.get(r.id) ?? []) // the SQL's order: best match first
}

// One allowance for the endpoint and the page.
export const searchedTooMuch = (req: Pick<PayloadRequest, 'headers' | 'payload'>) => overLimit(req, 'search', { max: 120 })

export const searchEndpoint: Endpoint = {
  path: '/search',
  method: 'get',
  handler: async (req) => {
    const q = cleanQuery(new URL(req.url ?? 'http://localhost').searchParams.get('q'))
    if (!q) return Response.json({ errors: [{ message: 'Send q: one to 100 characters.' }] }, { status: 400 })
    if (await searchedTooMuch(req)) return tooMany()
    return Response.json({ hits: await search(req.payload, q) }, { headers: { 'Cache-Control': 'no-store' } })
  },
}
