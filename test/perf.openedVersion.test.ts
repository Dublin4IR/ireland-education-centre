import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { q } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { newRow, openPage, saveOn } from './openedVersion.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// What the check of `openedVersion` costs (F3), over 3,000 universities with 5 versions each: at most two statements more than
// the same save without it, each reading few pages, by an index. In statements, BEGIN and COMMIT included.
const MORE = 2
const PAGES = 25 // one row by its id, and its newest version
// The same save without the value, measured on 28 Dec 2026 before the check was built. Quotes and companies get one more: the
// lock that keeps an invite's company from being written over (F4).
const PLAIN = { partners: 14, 'quote-requests': 10 + 1, companies: 10 + 1 }
const REFUSED = { visitor: 2, ended: 6 } // measured the same day

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
let editor: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  ;[boss, editor] = [await staffBrowser(payload, 'admin'), await staffBrowser(payload, 'editor')]
  await q(payload, 'TRUNCATE partners CASCADE')
  // Names of its own: the statistics of this table outlive its rows, and perf.facts.test.ts plans over rows named 'perf'.
  await q(payload, `INSERT INTO partners (name, slug, _status) SELECT 'opened-' || g, 'opened-' || g, 'published' FROM generate_series(1, 3000) g`)
  await q(payload, `INSERT INTO _partners_v (parent_id, version_name, version__status, latest, created_at, updated_at) SELECT p.id, p.name, 'published', n = 5, now() - make_interval(days => 6 - n), now() - make_interval(days => 6 - n) FROM partners p, generate_series(1, 5) n`)
  await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic) SELECT 'perf', 'c', 'perf-' || g || '@test.invalid', 'Other' FROM generate_series(1, 3000) g`)
  for (const table of ['partners', '_partners_v', 'quote_requests']) await q(payload, `VACUUM ANALYZE ${table}`)
})
afterAll(async () => {
  await q(payload, `TRUNCATE partners CASCADE`)
  await q(payload, `DELETE FROM quote_requests WHERE company_name = 'perf'`)
  for (const table of ['partners', '_partners_v', 'quote_requests']) await q(payload, `VACUUM (FULL, ANALYZE) ${table}`)
  await payload.destroy()
})

type Sql = { text: string; values: unknown[] }
const sentBy = async (run: () => Promise<{ status: number; body: unknown }>, status = 200) => {
  const { prototype } = (payload.db.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
  const real = prototype.query
  const sent: Sql[] = []
  prototype.query = function (...args) {
    const [first, values] = args as [string | { text: string; values?: unknown[] }, unknown[]?]
    sent.push(typeof first === 'string' ? { text: first, values: values ?? [] } : { text: first.text, values: values ?? first.values ?? [] })
    return real.apply(this, args)
  }
  try {
    const res = await run()
    expect(res.status, JSON.stringify(res.body)).toBe(status)
  } finally {
    prototype.query = real
  }
  return sent
}

const pagesOf = async ({ text, values }: Sql) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    const plan = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0].Plan
    return { pages: plan['Shared Hit Blocks'] + plan['Shared Read Blocks'], plan: JSON.stringify(plan) }
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
}

it.each(['partners', 'quote-requests', 'companies'] as const)('%s: a save without the value costs what it did, and with it at most two short statements more', async (slug) => {
  const place = await newRow(payload, slug)
  await saveOn(boss, place, 'warm') // what is read once per process is out of the way
  const plain = await sentBy(() => saveOn(boss, place, 'plain'))
  expect(plain.length, plain.map((s) => s.text.slice(0, 90)).join('\n')).toBeLessThanOrEqual(PLAIN[slug])

  const opened = await openPage(boss, place)
  const checked = await sentBy(() => saveOn(boss, place, 'checked', opened))
  expect((await saveOn(boss, place, 'old', opened)).status, 'the check is there').toBe(409)
  expect(checked.length, checked.map((s) => s.text.slice(0, 90)).join('\n')).toBeLessThanOrEqual(PLAIN[slug] + MORE)
  const known = new Set(plain.map((s) => s.text))
  for (const statement of checked.filter((s) => !known.has(s.text) && /^\s*(select|with)/i.test(s.text))) {
    const { pages, plan } = await pagesOf(statement)
    expect(pages, `${statement.text}\n${plan}`).toBeLessThanOrEqual(PAGES)
  }
})

it('an Editor, whose save also looks at the archive date, stays within the same two', async () => {
  const place = await newRow(payload, 'partners')
  await saveOn(editor, place, 'warm')
  const plain = await sentBy(() => saveOn(editor, place, 'plain'))
  const opened = await openPage(editor, place)
  const checked = await sentBy(() => saveOn(editor, place, 'checked', opened))
  expect((await saveOn(editor, place, 'old', opened)).status, 'the check is there').toBe(409)
  expect(checked.length).toBeLessThanOrEqual(plain.length + MORE)
})

it('a save that is refused for an old page is quick: 40 in a row under 4 seconds', async () => {
  const place = await newRow(payload, 'partners')
  const start = performance.now()
  for (let i = 0; i < 40; i++) expect((await saveOn(boss, place, 'old', '2020-01-01T00:00:00.000Z')).status).toBe(409)
  expect(performance.now() - start).toBeLessThan(4_000)
})

// F6: the words for an ended login are chosen on the way out of a refusal, which anybody can ask for without end.
it(`a refusal costs no more than before: ${REFUSED.visitor} statements for a visitor, ${REFUSED.ended} for an ended login`, async () => {
  const place = await newRow(payload, 'partners')
  const ended = await staffBrowser(payload, 'editor')
  await q(payload, 'DELETE FROM users_sessions WHERE _parent_id = $1', [ended.id])
  const count = async (who: Browser) => (await sentBy(() => saveOn(who, place, 'x'), 403)).map((s) => s.text.slice(0, 90))
  const [visitor, over] = [await count(new Browser()), await count(ended)]
  expect(visitor.length, visitor.join('\n')).toBeLessThanOrEqual(REFUSED.visitor)
  expect(over.length, over.join('\n')).toBeLessThanOrEqual(REFUSED.ended)
})

it('C8 the name on "Document locked" is one short statement more', async () => {
  const { id } = await newRow(payload, 'partners')
  await payload.db.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'partners', value: id }, user: { relationTo: 'users', value: boss.id } } })
  const opens = async (who: typeof editor) => {
    const user = { ...(await payload.findByID({ collection: 'users', id: who.id })), collection: 'users', _strategy: 'totp' } as never
    return sentBy(async () => ({ status: 200, body: await payload.find({ collection: 'payload-locked-documents', depth: 1, overrideAccess: false, pagination: false, user, where: { 'document.value': { equals: id } } }) }))
  }
  const sales = await staffBrowser(payload, 'sales') // hears no name
  const [named, plain] = [await opens(editor), await opens(sales)]
  expect(named.length - plain.length).toBe(1)
  for (const one of named.filter(({ text }) => /from "users"/.test(text))) expect((await pagesOf(one)).pages, one.text).toBeLessThanOrEqual(5) // one row by its id
})
