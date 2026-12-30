import { sql } from '@payloadcms/db-postgres'
import type { Endpoint, Payload, PayloadRequest } from 'payload'
import { tooMany } from '../accounts/endpoints'
import { overLimit } from '../db/formRate'
import { cleanQuery } from './rules'
import { text } from './text'
import type { Hit } from './views'

// D-180: Postgres full-text search over the stored columns (site/tables.ts), through one query of our own.
// Payload cannot run that query, so it does not check who may see a row. Two guards instead: the SQL names the same
// visibility the collections' access rules do, and every id it returns is then read back through the real rules
// (overrideAccess: false), so a row the rules hide can never be shown, whatever the SQL says.
//
// Every word typed must be in the row: in any form of it ("masters"), or from 3 letters on as the beginning of a word
// ("biotech"). A course also has the words of its level, its college and the cities of that college's campuses. They join here
// and not in the stored column, which can only hold its own row. The index still finds the courses by their own words.
type SQL = ReturnType<typeof sql>
const LIMIT = 30
const MAX_WORDS = 10 // the rest is not looked at, so that a long text costs no more than a short one

// Pages of our own that are no rows. In the database's hands too, so that one rule decides what matches.
const { essentials, nav } = text
const PAGES = [
  ['/visa', nav.visa, ''],
  ['/calculator', nav.calculator, ''],
  ['/essentials', nav.essentials, Object.values(essentials.categories).join(' ')],
  ['/scholarships', nav.scholarships, ''],
  ['/universities', nav.universities, ''],
  ['/courses', nav.courses, ''],
  ['/guide', nav.guide, ''],
]
const values = (rows: string[][]) => sql.join(rows.map((row) => sql`(${sql.join(row.map((v) => sql`${v}::text`), sql`, `)})`), sql`, `)
// Lower case, one space around each word.
const plain = (words: SQL) => sql`' ' || lower(regexp_replace(${words}, '[^[:alnum:]]+', ' ', 'g')) || ' '`
const matches = (search: SQL, words: SQL) => sql`NOT EXISTS (SELECT 1 FROM w WHERE NOT (
  ${search} @@ w.stem OR (length(w.word) >= 3 AND strpos(${words}, ' ' || w.word) > 0) OR (w.word = 'it' AND strpos(${words}, ' it ') > 0)))`

export const search = async (payload: Payload, q: string): Promise<Hit[]> => {
  const typed = [...new Set(q.normalize('NFC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [])].slice(0, MAX_WORDS)
  if (!typed.length) return []
  // For the index: the courses with any of the words, or with a word that begins with the same 3 letters.
  const maybe = sql`(to_tsquery('english', ${typed.join(' | ')}) || to_tsquery('simple', ${typed.map((word) => `${[...word].slice(0, 3).join('')}:*`).join(' | ')}))`
  const best = sql`(to_tsquery('english', ${typed.join(' | ')}) || to_tsquery('simple', ${typed.map((word) => `${word}:*`).join(' | ')}))`
  const it = typed.includes('it') // a stored column leaves this word out
  const colleges = sql`colleges AS MATERIALIZED (
      SELECT p.id, p.search, to_tsvector('english', t.words) AS all_words, ${plain(sql`t.words`)} AS plain
      FROM partners p JOIN ( -- the cities in one go: college by college reads four times the pages
        SELECT pa.id, concat_ws(' ', pa.name, string_agg(DISTINCT ca.city, ' ')) AS words
        FROM partners pa LEFT JOIN (SELECT partner_id, city FROM campuses WHERE _status = 'published') ca ON ca.partner_id = pa.id
        WHERE pa._status = 'published' AND pa.archived_at IS NULL GROUP BY pa.id
      ) t ON t.id = p.id
    ), levels AS MATERIALIZED (
      SELECT level, to_tsvector('english', label) AS all_words, ${plain(sql`label`)} AS plain FROM (VALUES ${values(Object.entries(text.courses.levels))}) l (level, label)
    )`
  // Asked first, so that a search without the word of a college or a level never reads every course.
  const { rows: near } = await payload.db.drizzle.execute<{ college: string | null; level: string | null }>(sql`
    WITH ${colleges} SELECT id AS college, NULL AS level FROM colleges WHERE all_words @@ ${maybe} UNION ALL SELECT NULL, level FROM levels WHERE all_words @@ ${maybe}`)
  const oneOf = (column: SQL, found: (string | null)[]) => (found.some(Boolean) ? sql` OR ${column} IN (${sql.join(found.filter(Boolean).map((v) => sql`${v}`), sql`, `)})` : sql``)
  const candidates = it ? sql`true` : sql`(c.search @@ ${maybe}${oneOf(sql`c.partner_id`, near.map((n) => n.college))}${oneOf(sql`c.level`, near.map((n) => n.level))})`

  const { rows } = await payload.db.drizzle.execute<{ kind: string; id: string }>(sql`
    WITH w AS MATERIALIZED ( -- "of" and "the" are no words to look for; "it" is, for information technology
      SELECT word, to_tsquery('english', word) AS stem FROM unnest(string_to_array(${typed.join(' ')}, ' ')) word
      WHERE word = 'it' OR numnode(to_tsquery('english', word)) > 0
    ), ${colleges}
    SELECT kind, id FROM (
      SELECT 'partners' AS kind, co.id::text AS id, ts_rank(co.search, ${best}) AS rank FROM colleges co WHERE ${matches(sql`co.all_words`, sql`co.plain`)}
      UNION ALL
      SELECT 'courses', c.id::text, ts_rank(c.search, ${best}) FROM courses c JOIN colleges co ON co.id = c.partner_id JOIN levels l ON l.level = c.level::text,
        LATERAL (SELECT c.search || co.all_words || l.all_words AS all_words, ${plain(sql`concat_ws(' ', c.title, c.subject)`)} || co.plain || l.plain AS plain OFFSET 0) t -- once for each course
        WHERE c._status = 'published' AND c.archived_at IS NULL AND ${candidates} AND ${matches(sql`t.all_words`, sql`t.plain`)}
      UNION ALL
      SELECT 'scholarships', s.id::text, ts_rank(s.search, ${best}) FROM scholarships s
        WHERE s._status = 'published' AND ${matches(sql`s.search`, plain(sql`concat_ws(' ', s.title, s.amount_text, s.who_can_apply)`))}
      UNION ALL
      SELECT 'guide-pages', g.id::text, ts_rank(g.search, ${best}) FROM guide_pages g WHERE g._status = 'published' AND ${matches(sql`g.search`, plain(sql`g.title`))}
      UNION ALL
      SELECT 'pages', p.href, ts_rank(p.search, ${best}) FROM (SELECT href, to_tsvector('english', title || ' ' || more) AS search, ${plain(sql`title || ' ' || more`)} AS plain FROM (VALUES ${values(PAGES)}) v (href, title, more)) p
        WHERE ${matches(sql`p.search`, sql`p.plain`)}
    ) r WHERE EXISTS (SELECT 1 FROM w) ORDER BY rank DESC, id LIMIT ${LIMIT}`)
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
  for (const [href, title] of PAGES) hits.set(href, { kind: 'pages', title, href })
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
