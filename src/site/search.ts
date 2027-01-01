import { sql } from '@payloadcms/db-postgres'
import type { Endpoint, Payload, PayloadRequest } from 'payload'
import { tooMany } from '../accounts/endpoints'
import { overLimit } from '../db/formRate'
import { cleanQuery } from './rules'
import { text } from './text'
import type { Found, Hit } from './views'

// D-180: Postgres full-text search over the stored columns (site/tables.ts), through one query of our own.
// Payload cannot run that query, so it does not check who may see a row. Two guards instead: the SQL names the same
// visibility the collections' access rules do, and every id it returns is then read back through the real rules
// (overrideAccess: false), so a row the rules hide can never be shown, whatever the SQL says.
//
// The answer is the rows with the most of the typed words: all of them, or else the closest ones, and then `closest` says so.
// A word that only a hidden row has counts as a word that nothing has. A row has a word in any form of it ("masters"), or
// from 3 letters on as the beginning of a word ("biotech"). A course also has the words of its level, its college and the
// cities of that college's campuses. They join here and not in the stored column, which can only hold its own row. The
// index still finds the courses by their own words.
//
// A provider of Student Essentials comes only when it has every word and one of them is in its name ("three sim", never
// "sim" alone), and stands under everything else: it must not take the place of a course (D-322).
type SQL = ReturnType<typeof sql>
const LIMIT = 30
// Every row here is a course or a college in Ireland for students: these words count only when nothing else is typed.
const EVERYWHERE = /^(ireland|irish|courses?|degrees?|program(me)?s?|students?|study|studying)$/
const ALSO: Record<string, string> = { bachelor: 'undergraduate', master: 'postgraduate' } // what else a level is called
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
const isWord = sql`(word = 'it' OR numnode(to_tsquery('english', word)) > 0)` // "of" and "the" are no words to look for; "it" is, for information technology

export const search = async (payload: Payload, q: string): Promise<Found> => {
  const typed = [...new Set(q.normalize('NFC').toLowerCase()
    .replace(/\b(\p{L})\.(?=\p{L})|\b(post|under)[ -]+(?=grad)/gu, '$1$2') // "b.sc" and "post-graduate" are one word
    .match(/[\p{L}\p{N}]+/gu) ?? [])]
  if (!typed.length) return { hits: [], closest: false, more: false }
  // For the index: the courses with any of the words, or with a word that begins with the same 3 letters.
  const anyOf = (list: string[], letters?: number) => sql`(to_tsquery('english', ${list.join(' | ')}) || to_tsquery('simple', ${list.map((word) => `${[...word].slice(0, letters).join('')}:*`).join(' | ')}))`
  const colleges = sql`colleges AS MATERIALIZED (
      SELECT p.id, p.search, to_tsvector('english', t.words) AS all_words, ${plain(sql`t.words`)} AS plain
      FROM partners p JOIN ( -- the cities in one go: college by college reads four times the pages
        SELECT pa.id, concat_ws(' ', pa.name, string_agg(DISTINCT ca.city, ' ')) AS words
        FROM partners pa LEFT JOIN (SELECT partner_id, city FROM campuses WHERE _status = 'published') ca ON ca.partner_id = pa.id
        WHERE pa._status = 'published' AND pa.archived_at IS NULL GROUP BY pa.id
      ) t ON t.id = p.id
    ), levels AS MATERIALIZED (
      SELECT level, to_tsvector('english', label) AS all_words, ${plain(sql`label`)} AS plain FROM (VALUES ${values(Object.entries(text.courses.levels).map(([level, label]) => [level, `${label} ${ALSO[level] ?? ''}`]))}) l (level, label)
    )`
  // Asked first, so that a search without the word of a college or a level never reads every course.
  const { rows: near } = await payload.db.drizzle.execute<{ college: string | null; level: string | null; word: string | null }>(sql`
    WITH ${colleges} SELECT id AS college, NULL AS level, NULL AS word FROM colleges WHERE all_words @@ ${anyOf(typed, 3)} UNION ALL SELECT NULL, level, NULL FROM levels WHERE all_words @@ ${anyOf(typed, 3)}
    UNION ALL SELECT NULL, NULL, word FROM unnest(string_to_array(${typed.join(' ')}, ' ')) word WHERE ${isWord}`)
  const real = near.flatMap((n) => n.word ?? [])
  const telling = real.filter((word) => !EVERYWHERE.test(word))
  const words = (telling.length ? telling : real).slice(0, MAX_WORDS)
  if (!words.length) return { hits: [], closest: false, more: false }
  const best = anyOf(words)
  const oneOf = (column: SQL, found: (string | null)[]) => (found.some(Boolean) ? sql` OR ${column} IN (${sql.join(found.filter(Boolean).map((v) => sql`${v}`), sql`, `)})` : sql``)
  const candidates = words.includes('it') ? sql`true` /* a stored column leaves this word out */ : sql`(c.search @@ ${anyOf(words, 3)}${oneOf(sql`c.partner_id`, near.map((n) => n.college))}${oneOf(sql`c.level`, near.map((n) => n.level))})`

  // How many of the words the row has.
  const has = (search: SQL, all: SQL) => sql.join(words.map((word) => sql`(${search} @@ to_tsquery('english', ${word})${word === 'it' ? sql` OR strpos(${all}, ' it ') > 0` : word.length >= 3 ? sql` OR strpos(${all}, ${` ${word}`}) > 0` : sql``})::int`), sql` + `)

  const { rows: found } = await payload.db.drizzle.execute<{ kind: string; id: string; has: number }>(sql`
    WITH ${colleges}
    SELECT kind, id, has FROM (
      SELECT 'partners' AS kind, co.id::text AS id, ts_rank(co.search, ${best}) AS rank, ${has(sql`co.all_words`, sql`co.plain`)} AS has FROM colleges co
      UNION ALL
      SELECT 'courses', c.id::text, ts_rank(c.search, ${best}), ${has(sql`t.all_words`, sql`t.plain`)} FROM courses c JOIN colleges co ON co.id = c.partner_id JOIN levels l ON l.level = c.level::text,
        LATERAL (SELECT c.search || co.all_words || l.all_words AS all_words, ${plain(sql`concat_ws(' ', c.title, c.subject)`)} || co.plain || l.plain AS plain OFFSET 0) t -- once for each course
        WHERE c._status = 'published' AND c.archived_at IS NULL AND ${candidates}
      UNION ALL
      SELECT 'scholarships', s.id::text, ts_rank(s.search, ${best}), ${has(sql`s.search`, sql`t.plain`)} FROM scholarships s,
        LATERAL (SELECT ${plain(sql`concat_ws(' ', s.title, s.amount_text, s.who_can_apply)`)} AS plain OFFSET 0) t WHERE s._status = 'published'
      UNION ALL
      SELECT 'guide-pages', g.id::text, ts_rank(g.search, ${best}), ${has(sql`g.search`, sql`t.plain`)} FROM guide_pages g, LATERAL (SELECT ${plain(sql`g.title`)} AS plain OFFSET 0) t WHERE g._status = 'published'
      UNION ALL
      SELECT 'essentials', e.id::text, 0, ${has(sql`t.all_words`, sql`t.plain`)} FROM essentials e JOIN (VALUES ${values(Object.entries(essentials.categories))}) v (category, label) ON v.category = e.category::text,
        LATERAL (SELECT to_tsvector('english', e.provider) AS name, ${plain(sql`e.provider`)} AS plain_name, to_tsvector('english', e.provider || ' ' || v.label) AS all_words, ${plain(sql`e.provider || ' ' || v.label`)} AS plain OFFSET 0) t
        WHERE e._status = 'published' AND ${has(sql`t.name`, sql`t.plain_name`)} > 0 AND ${has(sql`t.all_words`, sql`t.plain`)} = ${words.length}
      UNION ALL
      SELECT 'pages', p.href, ts_rank(p.search, ${best}), ${has(sql`p.search`, sql`p.plain`)} FROM (SELECT href, to_tsvector('english', title || ' ' || more) AS search, ${plain(sql`title || ' ' || more`)} AS plain FROM (VALUES ${values(PAGES)}) v (href, title, more) OFFSET 0) p
    ) r WHERE has > 0 ORDER BY has DESC, kind = 'essentials', rank DESC, id LIMIT ${LIMIT + 1}`) // one more than is shown, to know that there is more
  const equal = found.filter((r) => r.has === found[0].has)
  const rows = equal.slice(0, LIMIT)
  const ids = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.id)
  const read = async <T>(collection: 'partners' | 'courses' | 'scholarships' | 'guide-pages' | 'essentials', select: Record<string, true>): Promise<T[]> => {
    const found = ids(collection)
    return found.length ? ((await payload.find({ collection, where: { id: { in: found } }, select, limit: LIMIT, depth: 0, overrideAccess: false })).docs as T[]) : []
  }
  const [partners, courses, scholarships, guides, providers] = await Promise.all([
    read<{ id: string; name: string; slug: string }>('partners', { name: true, slug: true }),
    read<{ id: string; title: string; slug: string; partner: string }>('courses', { title: true, slug: true, partner: true }),
    read<{ id: string; title: string }>('scholarships', { title: true }),
    read<{ id: string; title: string; slug: string }>('guide-pages', { title: true, slug: true }),
    read<{ id: string; provider: string; category: string }>('essentials', { provider: true, category: true }),
  ])
  const owners = courses.length
    ? (await payload.find({ collection: 'partners', where: { id: { in: [...new Set(courses.map((c) => c.partner))] } }, select: { slug: true }, limit: LIMIT, depth: 0, overrideAccess: false })).docs
    : []
  const slugOf = new Map(owners.map((p) => [p.id, p.slug]))
  const hits = new Map<string, Hit>()
  for (const p of partners) hits.set(p.id, { kind: 'partners', title: p.name, href: `/universities/${p.slug}` })
  for (const c of courses) if (slugOf.has(c.partner)) hits.set(c.id, { kind: 'courses', title: c.title, href: `/courses/${slugOf.get(c.partner)}/${c.slug}` })
  for (const s of scholarships) hits.set(s.id, { kind: 'scholarships', title: s.title, href: `/scholarships#${s.id}` })
  for (const g of guides) hits.set(g.id, { kind: 'guide-pages', title: g.title, href: `/guide#${g.slug}` })
  for (const e of providers) hits.set(e.id, { kind: 'essentials', title: e.provider, href: `/essentials#e-${e.category}`, category: e.category })
  for (const [href, title] of PAGES) hits.set(href, { kind: 'pages', title, href })
  const shown = rows.flatMap((r) => hits.get(r.id) ?? []) // the SQL's order: best match first
  return { hits: shown, closest: shown.length > 0 && rows[0].has < words.length, more: equal.length > LIMIT }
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
    return Response.json(await search(req.payload, q), { headers: { 'Cache-Control': 'no-store' } })
  },
}
