import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { publish, uid } from './facts.helpers'
import { payloadInstance } from './helpers'
import { added, png, show, word } from './images.helpers'
import { accountBrowser, call, copies, cost, watch, type Who } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Budgets of fix round 1. B3: the two requests that kept the database busy on 24 Dec 2026, on 500 courses. B4: what deciding
// whether an image is public costs, with 2,000 images and 500 partners. 8 kB pages.
const MARK = `perf-${uid()}`
let payload: Payload
let image: { id: string; filename: string }
let hidden: { id: string; filename: string }
const who = {} as Record<'a visitor' | 'a student' | 'an Editor', Who>
// FULL: the space of rows that another file deleted would change the plans and the pages read.
const compact = async () => {
  for (const table of ['courses', 'partners', 'media']) await payload.db.pool.query(`VACUUM (FULL, ANALYZE) ${table}`)
}
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  const editor = await staffBrowser(payload, 'editor')
  Object.assign(who, { 'a visitor': null, 'a student': await accountBrowser(payload), 'an Editor': editor })
  const course = await publish(payload, 'courses')
  await copies(payload, 'courses', course.id, 500, { slug: `'${MARK}-' || n` })
  ;[image, hidden] = [await added(editor, { data: await png() }), await added(editor, { data: await png() })]
  const shown = await show(payload, image.id)
  const logos = await copies(payload, 'media', image.id, 2000, { alt: `'${MARK}'`, filename: `'${MARK}-' || n || '.png'` })
  // Of the 500, most have a logo of their own; some have none or gave no permission.
  const partners = await copies(payload, 'partners', shown.id, 500, { slug: `'${MARK}-' || n`, logo_id: `CASE WHEN n % 10 > 0 THEN ('{${logos.slice(0, 500).join(',')}}'::uuid[])[n] END`, logo_permission_on: `CASE WHEN n % 7 > 0 THEN now() END` })
  expect(partners).toHaveLength(500)
  await compact()
})
afterAll(async () => {
  await payload.db.pool.query('DELETE FROM courses WHERE slug LIKE $1', [`${MARK}%`])
  await payload.db.pool.query('DELETE FROM partners WHERE slug LIKE $1', [`${MARK}%`])
  await payload.db.pool.query('DELETE FROM media WHERE alt = $1', [MARK])
  await compact()
  await payload.destroy()
})

const ATTACKS: [string, string][] = [
  ['1,500 sort keys, 20 KB', `limit=1&sort=${Array(1500).fill('partner.name').join(',')}`],
  ['60,000 filter words, 120 KB', `limit=1&where[title][like]=${Array(60_000).fill('a').join('+')}`],
]
it.each(ATTACKS.flatMap(([what, query]) => (['a visitor', 'a student'] as const).flatMap((name) => (['in the address', 'as a POST'] as const).map((how) => [what, name, how, query] as const))))(
  'B3 %s, from %s, %s: answered within 300 ms',
  async (_, name, how, query) => {
    await call(who[name], 'GET', '/courses?limit=1') // the first request starts things that later ones find ready
    const start = performance.now()
    const { status } =
      how === 'as a POST'
        ? await call(who[name], 'POST', '/courses', query, { 'content-type': 'application/x-www-form-urlencoded', 'x-http-method-override': 'GET' })
        : await call(who[name], 'GET', `/courses?${query}`)
    const took = performance.now() - start
    expect(took).toBeLessThan(300)
    expect(status).toBe(400)
  },
  30_000,
)

it('B1 a refused request costs a visitor no database page at all', async () => {
  const { queries } = await watch(payload, () => call(null, 'GET', '/courses?limit=101'))
  expect(queries.map((q) => q.text.slice(0, 100))).toEqual([])
})

// The unique name, the logo index and the partner's row are a handful of pages; reading all partners (about 30) does not fit, as it grows with them.
it.each([
  ['a visitor, a public logo', 'a visitor', () => image, 200],
  ['a student, a public logo', 'a student', () => image, 200],
  ['an Editor, a public logo', 'an Editor', () => image, 200],
  ['a visitor, a hidden image', 'a visitor', () => hidden, 404],
  ['a visitor, no such image', 'a visitor', () => ({ filename: `${word()}.png` }), 404],
] as const)('B4 opening one image, %s: at most 4 reads and 25 pages', async (_, name, which, status) => {
  const { result, queries } = await watch(payload, () => call(who[name], 'GET', `/media/file/${which().filename}`))
  expect(result.status).toBe(status)
  // Who is asking is read first, for a person who signed in; that is not what this budget is about.
  const got = await cost(payload, queries.filter((q) => /"(media|partners)"|\b(media|partners)\b/.test(q.text)))
  expect(got.queries.length, JSON.stringify(got)).toBeGreaterThan(0)
  expect(got.queries.length, JSON.stringify(got)).toBeLessThanOrEqual(4)
  expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(25)
  expect(got.scans, JSON.stringify(got)).not.toContain('media')
})

it('B4 a visitor lists 100 images, or reads one, without reading the tables once per image', async () => {
  for (const [path, reads, pages] of [['/media?limit=100&sort=-createdAt', 6, 1500], [`/media/${image.id}`, 6, 300]] as const) {
    const { result, queries } = await watch(payload, () => call(null, 'GET', path))
    expect(result.status).toBe(200)
    const got = await cost(payload, queries)
    expect(got.queries.length, JSON.stringify(got)).toBeLessThanOrEqual(reads)
    expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(pages)
  }
})
