import { rmSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { asked, delayImages, imageRequests, mendImages } from './fakeImages'
import { payloadInstance } from './helpers'
import { add, added, ask, askJson, bucket, CACHE, db, logOf, notCached, openUrl, png, pngOf, PRIVATE, replace, show, word } from './images.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// E9: a storage that takes the connection and never answers. Every case waits for the real time limits (about 20 seconds), so
// they all run at the same time in `beforeAll`, beside a healthy but slow storage, and the tests read what came of it.
const LIMIT = 25_000
type Answer = Awaited<ReturnType<typeof ask>>
type Timed = { ms: number; res: Answer | null } // null: no answer within the limit
const running: Promise<unknown>[] = []
const timed = async (limit: number, request: Promise<Answer>): Promise<Timed> => {
  running.push(request)
  const start = Date.now()
  let timer: NodeJS.Timeout | undefined
  const res = await Promise.race([request, new Promise<null>((resolve) => (timer = setTimeout(resolve, limit, null)))])
  clearTimeout(timer)
  return { ms: Date.now() - start, res }
}
const failed = ({ res, ms }: Timed) => {
  expect(res, `no answer after ${ms} ms`).not.toBeNull()
  expect(res!.status).toBeGreaterThanOrEqual(500)
  notCached(res!)
}

let payload: Payload
let editor: Awaited<ReturnType<typeof staffBrowser>>
let admin: Awaited<ReturnType<typeof staffBrowser>>
let sql: ReturnType<typeof db>
let watcher: { connect: () => Promise<unknown>; end: () => Promise<unknown>; query: (text: string) => Promise<{ rows: { n: number }[] }> }
// Transactions left open, seen from a connection of its own: the app's pool may be used up.
const openTransactions = async () =>
  (await watcher.query(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`)).rows[0].n

const ran = { upload: word(), large: word(), slow: word() }
let docs: Record<'replace' | 'head' | 'get' | 'remove' | 'old' | 'slow', Awaited<ReturnType<typeof added>>>
let got: Record<'upload' | 'large' | 'replace' | 'head' | 'get' | 'remove' | 'old' | 'slowUpload' | 'slowOpen' | 'slowReplace', Timed>
let lines: string[]
let left: number
let stuck = false // then the pool never closes
let requests: string[]
const images = { slow: Buffer.alloc(0), old: Buffer.alloc(0), next: Buffer.alloc(0) }

beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  ;[editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
  sql = db(payload)
  watcher = new (payload.db as unknown as { pg: { Client: new (o: object) => typeof watcher } }).pg.Client({ connectionString: process.env.DATABASE_URL })
  await watcher.connect()
  ;[images.slow, images.old, images.next] = [await png(), await png(), await png()]
  const name = (what: string) => `${what}-${word()}.png`
  docs = {
    replace: await added(editor, { data: await png() }),
    head: await added(editor, { data: await png() }),
    get: await added(editor, { data: await png(), name: name('getonly') }),
    remove: await added(editor, { data: await png() }),
    old: await added(editor, { data: images.old, name: name('oldonly') }),
    slow: await added(editor, { data: images.slow, name: name('slow') }),
  }
  for (const { id } of [docs.head, docs.get, docs.slow]) await show(payload, id) // opened below by a visitor
  const file = { data: await png() }
  const large = { data: await pngOf(3 * 1024 * 1024) } // large enough for the client to ask first whether to send it
  delayImages(
    { ms: 4_000, when: (_, key) => key.startsWith('slow') },
    { ms: Infinity, when: (method, key) => (key.startsWith('getonly') ? method === 'GET' : key.startsWith('oldonly') ? method === 'DELETE' : true) },
  )
  imageRequests.length = 0
  lines = await logOf(payload, async () => {
    const cases = {
      upload: timed(LIMIT, add(editor, file, { alt: ran.upload })),
      large: timed(LIMIT, add(editor, large, { alt: ran.large })),
      replace: timed(LIMIT, replace(editor, docs.replace.id, file)),
      head: timed(LIMIT, openUrl(docs.head.url)),
      get: timed(LIMIT, openUrl(docs.get.url)),
      remove: timed(LIMIT, ask(admin, 'DELETE', `/media/${docs.remove.id}`)),
      old: timed(LIMIT, replace(editor, docs.old.id, { data: images.next, name: name('oldonly') })),
      slowUpload: timed(LIMIT, add(editor, { data: images.next, name: name('slow') }, { alt: ran.slow })),
      slowOpen: timed(LIMIT, openUrl(docs.slow.url)),
      slowReplace: timed(LIMIT, added(editor, { data: images.old, name: name('slow') }).then((d) => replace(editor, d.id, { data: images.next, name: name('slow') }))),
    }
    got = Object.fromEntries(await Promise.all(Object.entries(cases).map(async ([what, one]) => [what, await one]))) as typeof got
    left = await openTransactions()
  })
  requests = asked()
  await mendImages()
  await Promise.allSettled(running)
})
afterAll(async () => {
  await mendImages()
  await watcher.end()
  if (!stuck) await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

it('E9 an upload fails within 25 seconds and leaves no row and no file, a large one too', async () => {
  for (const what of ['upload', 'large'] as const) {
    failed(got[what])
    expect(await sql.byAlt(ran[what])).toEqual([])
  }
})

it('E9 a replace fails within 25 seconds and the old image stays, also when only the removal of the old file hangs', async () => {
  failed(got.replace)
  expect((await sql.row(docs.replace.id)).filename).toBe(docs.replace.filename)
  expect((await openUrl(docs.replace.url, {}, editor)).status).toBe(200)
  expect(got.old.res, 'no answer').not.toBeNull()
  const row = await sql.row(docs.old.id)
  const { status, bytes } = await openUrl(row.url, {}, editor)
  expect(status).toBe(200)
  expect([images.old, images.next].some((b) => b.equals(bytes))).toBe(true)
})

it('E9 opening an image fails within 25 seconds, not kept by a cache, whichever of the two requests hangs', () => {
  failed(got.head)
  failed(got.get)
})

it('E9 a delete answers within 25 seconds and removes the row', async () => {
  expect(got.remove.res, 'no answer').not.toBeNull()
  expect(got.remove.res!.status).toBe(200)
  expect(await sql.row(docs.remove.id)).toBeUndefined()
})

it('E9 no database transaction is left open', () => expect(left).toBe(0))

it('E9 a request is tried twice, not more', () => {
  const tries = (method: string, name: string) => requests.filter((r) => r === `${method} ${name}`).length
  expect(tries('HEAD', docs.head.filename)).toBe(2)
  expect(tries('GET', docs.get.filename)).toBe(2)
  expect(tries('DELETE', docs.remove.filename)).toBe(2)
})

it('E9 S5 the log says it was a timeout, for every action, without the bucket, the key id or the address', () => {
  const timeouts = lines.filter((line) => /TimeoutError|ETIMEDOUT/.test(line))
  expect(timeouts.some((line) => line.includes(docs.remove.id)), 'the delete').toBe(true)
  expect(timeouts.length, 'upload, large, replace, old, head, get, delete').toBeGreaterThanOrEqual(7)
  expect(lines.filter((line) => PRIVATE().test(line)).map((line) => line.slice(0, 600))).toEqual([])
})

it('E9 a healthy storage that needs 4 seconds for each answer still works', async () => {
  expect([got.slowUpload.res?.status, got.slowOpen.res?.status, got.slowReplace.res?.status]).toEqual([201, 200, 200])
  expect(got.slowOpen.ms, 'really slow').toBeGreaterThan(7_500)
  expect(got.slowOpen.res!.bytes.equals(images.slow)).toBe(true)
  expect(got.slowOpen.res!.headers.get('cache-control')).toBe(CACHE)
  for (const doc of [got.slowUpload.res!.json.doc, got.slowReplace.res!.json.doc]) expect((await openUrl(doc.url, {}, editor)).bytes.equals(images.next)).toBe(true)
  for (const doc of [got.slowUpload.res!.json.doc, docs.slow]) expect(requests.filter((r) => r === `PUT ${doc.filename}`).length, 'not sent twice').toBeLessThanOrEqual(1)
})

it('E9 with 13 uploads hanging at the same time, a visitor is answered within 30 seconds', async () => {
  const [alt, file] = [word(), { data: await png() }]
  // As on a site in use: the connections of the pool are open, so the uploads start at the same moment and take all of them.
  // An upload that then asks for a second connection inside its transaction waits for the others, and they for it.
  await Promise.all(Array.from({ length: 9 }, () => add(editor, file)))
  const before = bucket()
  delayImages({ ms: Infinity, when: () => true })
  const { pool } = payload.db
  const uploads = Promise.all(Array.from({ length: 13 }, () => add(editor, file, { alt }).catch(() => null)))
  // The pile is there: every connection of the pool is held by an open transaction, and more is asked for.
  await vi.waitFor(async () => expect([await openTransactions(), pool.waitingCount > 0]).toEqual([pool.options.max, true]), { timeout: 10_000 })
  const visitor = await timed(30_000, askJson(null, 'GET', '/partners?limit=1', undefined))
  // Those still waiting go through now, so that the test need not wait for them.
  await mendImages()
  const answers = await Promise.race([uploads, new Promise<null>((resolve) => setTimeout(resolve, 10_000, null))])
  stuck = answers === null
  expect(visitor.res, `no answer after ${visitor.ms} ms`).not.toBeNull()
  expect(visitor.res!.status).toBe(200)
  expect(answers, 'uploads that never end, although storage answers again').not.toBeNull()
  expect(await openTransactions()).toBe(0)
  const kept = answers!.filter((a) => a?.status === 201).length
  expect(await sql.byAlt(alt)).toHaveLength(kept)
  expect(bucket()).toHaveLength(before.length + kept)
})
