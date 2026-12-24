import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { asked, imageRequests, images } from './fakeImages'
import { payloadInstance } from './helpers'
import { add, added, openUrl, png, pngOf, show, word } from './images.helpers'
import { document, make, PartnerPage, PartnersPage, withSettings } from './public.helpers'
import { copies } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

// Budgets for images: what one costs the database and the bucket. The rows are really there (the file route reads
// outside any transaction of a test) and are taken away afterwards. 8 kB pages.
const MB4 = 4 * 1024 * 1024
let payload: Payload
let editor: Awaited<ReturnType<typeof staffBrowser>>
let restore: () => Promise<void>
beforeAll(async () => {
  payload = await payloadInstance()
  restore = await withSettings(payload)
  editor = await staffBrowser(payload, 'editor')
})
afterAll(async () => {
  await payload.db.pool.query(`DELETE FROM media WHERE alt = 'perf-image'`)
  await payload.db.pool.query(`DELETE FROM partners WHERE slug LIKE 'perf-image-%'`)
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) media') // FULL: the space of deleted rows would change the pages read
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) partners')
  await restore()
  await payload.destroy()
})

type Query = { text: string; values?: unknown[] }
type Plan = { 'Node Type': string; 'Relation Name'?: string; 'Shared Hit Blocks': number; 'Shared Read Blocks': number; Plans?: Plan[] }
const scans = (p: Plan): string[] => [...(p['Node Type'] === 'Seq Scan' ? [p['Relation Name'] ?? ''] : []), ...(p.Plans ?? []).flatMap(scans)]
// Every SELECT that any connection sends while `run` works, then each again with EXPLAIN.
const measure = async (run: () => Promise<unknown>) => {
  const c = await payload.db.pool.connect()
  let proto = Object.getPrototypeOf(c)
  while (!Object.hasOwn(proto, 'query')) proto = Object.getPrototypeOf(proto)
  c.release()
  const caught: Query[] = []
  const real = proto.query as (...a: unknown[]) => unknown
  const spy = vi.spyOn(proto, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const [q, values] = args as [Query | string, unknown[] | undefined]
    const text = typeof q === 'string' ? q : q.text
    if (/^\s*(select|with)/i.test(text)) caught.push({ text, values: Array.isArray(values) ? values : (q as Query).values })
    return Reflect.apply(real, this, args)
  })
  try {
    await run()
  } finally {
    spy.mockRestore()
  }
  const plans: Plan[] = []
  for (const { text, values } of caught) plans.push((await payload.db.pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0].Plan)
  return { queries: caught.map((q) => q.text.slice(0, 120)), pages: plans.reduce((t, p) => t + p['Shared Hit Blocks'] + p['Shared Read Blocks'], 0), scans: plans.flatMap(scans) }
}

it('P1 opening an image among 2,000: at most 2 requests to the bucket, no full scan, few pages', async () => {
  const doc = await added(editor, { data: await png() })
  // Enough partners for the index on their logo to be worth it, so the pages do not depend on what other files left.
  await copies(payload, 'partners', (await show(payload, doc.id)).id, 500, { slug: `'perf-image-' || n`, logo_id: 'NULL' })
  await payload.db.pool.query(`
    INSERT INTO media (alt, filename, url, mime_type, filesize, width, height)
    SELECT 'perf-image', 'perf-' || gen_random_uuid() || '.png', '/api/media/file/perf.png', 'image/png', 50000, 200, 100 FROM generate_series(1, 2000)`)
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) media') // FULL: the space of deleted rows would change the pages read
  await payload.db.pool.query('VACUUM (FULL, ANALYZE) partners')
  imageRequests.length = 0
  const got = await measure(async () => expect((await openUrl(doc.url)).status).toBe(200))
  expect(asked().length).toBeLessThanOrEqual(2)
  expect(got.queries.length, JSON.stringify(got)).toBeGreaterThan(0) // the row was looked for
  expect(got.queries.length, JSON.stringify(got)).toBeLessThanOrEqual(3)
  expect(got.scans, JSON.stringify(got)).not.toContain('media')
  // One look-up by the unique file name is 3 pages (two of the index, one of the row). The whole table is over 40.
  expect(got.pages, JSON.stringify(got)).toBeLessThanOrEqual(12)
  // And an address without an image costs no more.
  const none = await measure(() => openUrl(`/api/media/file/${word()}.png`))
  expect(none.scans, JSON.stringify(none)).not.toContain('media')
  expect(none.pages, JSON.stringify(none)).toBeLessThanOrEqual(12)
})

it('P2 uploading a 4 MB image: one PUT, under 3 seconds', async () => {
  const data = await pngOf(MB4)
  imageRequests.length = 0
  const start = performance.now()
  const { status, json } = await add(editor, { data })
  const took = performance.now() - start
  expect(status).toBe(201)
  expect(asked()).toEqual([`PUT ${json.doc.filename}`])
  expect(images.get(json.doc.filename)?.body.length).toBe(MB4)
  expect(took).toBeLessThan(3000)
})

it('P3 building the partner pages with a logo asks the bucket nothing', async () => {
  const alt = word()
  const logo = await added(editor, { data: await png() }, { alt })
  const p = await make(payload, 'partners', { name: `Logo ${word()}`, slug: `l-${word()}`, website: 'https://l.test.invalid', logoPermissionOn: '2026-01-05T12:00:00.000Z', logo: logo.id })
  imageRequests.length = 0
  for (const page of [await document(PartnerPage, { params: { slug: p.slug }, searchParams: {} }), await document(PartnersPage)]) expect(page).toContain(alt)
  expect(asked()).toEqual([])
})
