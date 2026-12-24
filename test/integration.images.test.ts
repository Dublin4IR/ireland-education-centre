import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { rmSync } from 'node:fs'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from '../src/migrations'
import { staffBrowser } from './applications.helpers'
import { op, uid } from './facts.helpers'
import { asked, breakImages, imageRequests, images, mendImages, stopImages, VALID_KEY } from './fakeImages'
import { payloadInstance, staff } from './helpers'
import { add, added, ask, askJson, bucket, CACHE, db, form, jpeg, notCached, onDisk, open, openUrl, png, pngOf, replace, show, webp, word } from './images.helpers'
import { document, make, PartnerPage, PartnersPage, withSettings } from './public.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

// Images in the bucket, through the real REST handler and the real database. The codes are the criteria of the brief.
const MB4 = 4 * 1024 * 1024
let payload: Payload
let editor: Awaited<ReturnType<typeof staffBrowser>>
let admin: Awaited<ReturnType<typeof staffBrowser>>
let restore: () => Promise<void>
let sql: ReturnType<typeof db>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  ;[editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
  sql = db(payload)
})
beforeEach(() => void (imageRequests.length = 0))
afterEach(mendImages)
afterAll(async () => {
  await restore()
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

// Every row of these opens, with bytes that are one of `allowed`. As an Editor: who else may open an image is in security.imageAccess.test.ts.
const allOpen = async (rows: { url: string }[], allowed: Buffer[], what = '') => {
  for (const { url } of rows) {
    const res = await openUrl(url, {}, editor)
    expect(res.status, `${what}: a row without its file, ${url}`).toBe(200)
    expect(allowed.some((b) => b.equals(res.bytes)), `${what}: ${url} opens another image`).toBe(true)
  }
}

// A file sent for rows found by `where`: 400, and nothing asked of storage, stored or changed. Then storage works again and every row opens.
const refusedForSeveral = async (docs: { id: string; url: string }[], files: Buffer[], next: Buffer) => {
  const [before, rows] = [bucket(), await sql.all()]
  imageRequests.length = 0
  const where = `/media?where[id][in]=${docs.map((d) => d.id).join(',')}`
  for (const [fields, query] of [[{}, ''], [{ alt: 'Changed' }, ''], [{ alt: 'Changed' }, '&select[alt]=true']] as const)
    for (const who of [editor, admin]) expect((await ask(who, 'PATCH', where + query, form(fields, { data: next }))).status).toBe(400)
  expect(asked()).toEqual([])
  expect(bucket()).toEqual(before)
  expect(await sql.all()).toEqual(rows)
  await mendImages()
  for (const [i, doc] of docs.entries()) await allOpen([doc], [files[i]], 'several')
}

describe('uploading', () => {
  it.each([
    ['a PNG', png, 'logo.png', 'image/png'],
    ['a JPEG', jpeg, 'logo.jpg', 'image/jpeg'],
    ['a WebP', webp, 'logo.webp', 'image/webp'],
  ])('C1 %s from an Editor: the same bytes and type in the bucket, one PUT, nothing on disk', async (_, make, name, type) => {
    const data = await make()
    const alt = word()
    const doc = await added(editor, { data, name, type }, { alt })
    expect(asked()).toEqual([`PUT ${doc.filename}`])
    expect(imageRequests[0].headers).not.toHaveProperty('x-amz-acl')
    const kept = images.get(doc.filename)!
    expect(kept.body.equals(data)).toBe(true)
    expect(kept.type).toBe(type)
    expect(onDisk()).toEqual([])
    // The plugin updates the row a second time after the PUT: nothing of the row may be lost in it.
    const rows = await sql.byAlt(alt)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ filename: doc.filename, mime_type: type, uploaded_by_id: editor.id })
    expect(Number(rows[0].filesize)).toBe(data.length)
  })

  it.each(['?select[alt]=true', '?select[alt]=true&depth=0', '?depth=2', '?select[filename]=false', '?select[mimeType]=false'])('C1 whatever the answer is trimmed to (%s), the file is stored and the row whole', async (query) => {
    const data = await png()
    const alt = word()
    const { status } = await add(editor, { data }, { alt }, query)
    const rows = await sql.byAlt(alt)
    if (status !== 201) return expect(rows).toEqual([])
    expect(rows).toHaveLength(1)
    expect(images.get(rows[0].filename)?.body.equals(data), 'the file is in the bucket').toBe(true)
    expect(rows[0].uploaded_by_id).toBe(editor.id)
    // The same for replacing, and for deleting.
    const second = await png()
    expect((await replace(editor, rows[0].id, { data: second }, {}, query)).status).toBe(200)
    const after = await sql.row(rows[0].id)
    expect(images.get(after.filename)?.body.equals(second), 'the new file is in the bucket').toBe(true)
    if (after.filename !== rows[0].filename) expect(images.has(rows[0].filename), 'the old file is gone').toBe(false)
    expect((await ask(admin, 'DELETE', `/media/${after.id}${query}`)).status).toBe(200)
    expect(images.has(after.filename), 'nothing left after the delete').toBe(false)
  })

  it.each([
    'Átha Cliath.png', 'my logo.png', '100% Irish.png', '%2e%2e%2fx.png', 'a#b.png', 'a?b=c.png', 'a/b/c.png', '../../up.png', 'a\\b.png', 'লোগো.png', 'شعار.png', '😀🎓.png', `${'x'.repeat(300)}.png`,
    `${'é'.repeat(300)}.png`, '.png', '..png', 'logo.PNG', 'a&b+c.png', "it's (1).png", 'con.png', 'aux.png', 'no extension',
  ])('E1 a file named %j is stored under a key Supabase takes, and its address opens it', async (name) => {
    const data = await png()
    const alt = word()
    const doc = await added(editor, { data, name }, { alt })
    expect(asked()).toEqual([`PUT ${doc.filename}`]) // the fake refuses a bad key as Supabase does
    expect(doc.filename).toMatch(VALID_KEY)
    expect(doc.filename).toMatch(/^[A-Za-z0-9._-]+-[0-9a-f]{8}(\.[A-Za-z0-9]+)?$/) // the random part, before the extension if there is one
    expect(doc.filename.length).toBeLessThanOrEqual(255) // 100, and the random part
    await allOpen([doc], [data])
    expect((await sql.byAlt(alt))[0].filename).toBe(doc.filename)
  })

  it('E2 two uploads with one name both stay, under different names', async () => {
    const [a, b] = [await png(), await png()]
    const name = `${word()}.png`
    const first = await added(editor, { data: a, name })
    const second = await added(editor, { data: b, name })
    expect(second.filename).not.toBe(first.filename)
    await allOpen([first], [a])
    await allOpen([second], [b])
    // Names that differ only in what safeName takes away.
    const w = word()
    const [c, d] = [await png(), await png()]
    const third = await added(editor, { data: c, name: `${w} é.png` })
    const fourth = await added(editor, { data: d, name: `${w}-e.png` })
    expect(fourth.filename).not.toBe(third.filename)
    await allOpen([third], [c])
    await allOpen([fourth], [d])
  })

  it('E2 a stored name is the safe name and a random part before the extension, and is never used twice', async () => {
    const w = word()
    const [name, stored] = [`${w} é.png`, new RegExp(`^${w}-e-[0-9a-f]{8}\\.png$`)]
    const seen: { filename: string; url: string }[] = []
    const keep = async (doc: { filename: string; url: string }, data: Buffer) => {
      expect(doc.filename).toMatch(stored)
      await allOpen([doc], [data])
      seen.push(doc)
    }
    // Uploaded, deleted and uploaded again; then replaced by files of the same name. A cache may still hold every earlier address.
    const [a, b, c, d] = [await png(), await png(), await png(), await png()]
    const first = await added(editor, { data: a, name })
    await keep(first, a)
    expect((await ask(admin, 'DELETE', `/media/${first.id}`)).status).toBe(200)
    const second = await added(editor, { data: b, name })
    await keep(second, b)
    for (const data of [c, d]) {
      const { status, json } = await replace(editor, second.id, { data, name })
      expect(status).toBe(200)
      await keep(json.doc, data)
    }
    expect(new Set(seen.map((s) => s.filename)).size).toBe(4)
    expect(new Set(seen.map((s) => s.url)).size).toBe(4)
    // The name an image was given is one a caller can send too.
    const again = await added(editor, { data: a, name: seen[3].filename })
    expect(seen.map((s) => s.filename)).not.toContain(again.filename)
  })

  it('E2 at the same moment: none takes the place of another', async () => {
    const files = await Promise.all([png(), png(), png()])
    const [name, alt] = [`${word()}.png`, word()]
    const answers = await Promise.all(files.map((data) => add(editor, { data, name }, { alt })))
    const kept = answers.flatMap((r, i) => (r.status === 201 ? [{ doc: r.json.doc, data: files[i] }] : []))
    expect(kept.length).toBeGreaterThan(0)
    for (const { doc, data } of kept) await allOpen([doc], [data], 'upload')
    expect((await sql.byAlt(alt)).map((r) => r.filename).sort()).toEqual(kept.map((k) => k.doc.filename).sort())
  })

  it('E7 exactly 4 MB is accepted, one byte more is refused with 413 and stored nowhere', async () => {
    const most = await pngOf(MB4)
    const doc = await added(editor, { data: most })
    expect(images.get(doc.filename)!.body.equals(most)).toBe(true)
    const before = bucket()
    for (const size of [MB4 + 1, 11 * 1024 * 1024]) {
      const alt = word()
      const data = await pngOf(size)
      imageRequests.length = 0
      expect((await add(editor, { data }, { alt })).status, `${size}`).toBe(413)
      expect((await replace(editor, doc.id, { data })).status, `replace ${size}`).toBe(413)
      expect(asked()).toEqual([])
      expect(await sql.byAlt(alt)).toEqual([])
    }
    expect(bucket()).toEqual(before)
    expect((await sql.row(doc.id)).filename).toBe(doc.filename)
    expect(onDisk()).toEqual([])
  })
})

describe('serving', () => {
  it('C2 a visitor gets the same bytes, the type and the cache header, and no cookie', async () => {
    for (const [data, name, type] of [[await png(), 'a.png', 'image/png'], [await jpeg(), 'a.jpg', 'image/jpeg'], [await webp(), 'a.webp', 'image/webp']] as const) {
      const doc = await added(editor, { data, name, type })
      await show(payload, doc.id)
      const res = await openUrl(doc.url)
      expect(res.status).toBe(200)
      expect(res.bytes.equals(data)).toBe(true)
      expect(res.headers.get('content-type')).toBe(type)
      expect(res.headers.get('content-length')).toBe(String(data.length))
      expect(res.headers.get('cache-control')).toBe(CACHE)
      expect(res.headers.get('set-cookie')).toBeNull() // Vercel would not cache it
    }
  })

  it('C3 the partner pages show the logo from our own address, and that address opens it', async () => {
    const data = await png()
    const alt = word()
    const logo = await added(editor, { data, name: 'Ollscoil Átha Cliath.png' }, { alt })
    const p = await make(payload, 'partners', { name: `Logo ${word()}`, slug: `l-${word()}`, website: 'https://l.test.invalid', logoPermissionOn: '2026-01-05T12:00:00.000Z', logo: logo.id })
    for (const page of [await document(PartnerPage, { params: { slug: p.slug }, searchParams: {} }), await document(PartnersPage)]) {
      const src = [...page.matchAll(/<img[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(alt))?.match(/src="([^"]*)"/)?.[1]
      expect(src).toMatch(/^\/api\/media\/file\//)
      const res = await openUrl(src!)
      expect(res.status).toBe(200)
      expect(res.bytes.equals(data)).toBe(true)
      expect(res.headers.get('content-type')).toBe('image/png')
    }
  })

  it('E4 a row whose object is missing is 404, not kept by a cache', async () => {
    const doc = await added(editor, { data: await png() })
    await show(payload, doc.id)
    images.delete(doc.filename)
    for (const headers of [{}, { range: 'bytes=0-1' }, { 'if-none-match': '"x"' }]) {
      const res = await openUrl(doc.url, headers as Record<string, string>)
      expect(res.status).toBe(404)
      notCached(res)
    }
  })

  it('E4 a file in the bucket that has no row is 404', async () => {
    const [name, data] = [`${word()}.png`, await png()]
    images.set(name, { body: data, type: 'image/png', modified: new Date() })
    for (const headers of [{}, { range: 'bytes=0-1' }]) {
      const res = await open(name, headers as Record<string, string>)
      expect(res.status).toBe(404)
      expect(res.bytes.includes(data.subarray(0, 8))).toBe(false)
      notCached(res)
    }
    images.delete(name)
  })

  it('E6 If-None-Match with the ETag is 304 with one request to the bucket', async () => {
    const doc = await added(editor, { data: await png() })
    await show(payload, doc.id)
    const etag = (await openUrl(doc.url)).headers.get('etag')!
    expect(etag).toBeTruthy()
    imageRequests.length = 0
    const res = await openUrl(doc.url, { 'if-none-match': etag })
    expect(res.status).toBe(304)
    expect(res.bytes).toHaveLength(0)
    expect(asked()).toHaveLength(1)
    expect((await openUrl(doc.url, { 'if-none-match': '"another"' })).status).toBe(200)
  })

  it('E6 a range is 206 with those bytes; a bad range is 416, not kept by a cache', async () => {
    const data = await png()
    const doc = await added(editor, { data })
    await show(payload, doc.id)
    const last = data.length - 1
    for (const [range, from, to] of [['bytes=2-5', 2, 5], ['bytes=0-0', 0, 0], ['bytes=10-', 10, last], ['bytes=-4', last - 3, last], ['bytes=5-999999', 5, last]] as const) {
      const res = await openUrl(doc.url, { range })
      expect(res.status, range).toBe(206)
      expect(res.bytes.equals(data.subarray(from, to + 1)), range).toBe(true)
      expect(res.headers.get('content-range'), range).toBe(`bytes ${from}-${to}/${data.length}`)
      expect(res.headers.get('content-length'), range).toBe(String(to - from + 1))
    }
    for (const range of ['bytes=999999-', 'bytes=5-2', 'nonsense']) {
      const res = await openUrl(doc.url, { range })
      expect(res.status, range).toBe(416)
      expect(res.bytes, range).toHaveLength(0)
      notCached(res, range)
    }
  })
})

describe('replacing and deleting', () => {
  it('C4 a new file: the old object goes after the new one is in, and the new one is served', async () => {
    const [a, b] = [await png(), await jpeg()]
    const doc = await added(editor, { data: a, name: `${word()}.png` })
    await show(payload, doc.id)
    imageRequests.length = 0
    const { status, json } = await replace(editor, doc.id, { data: b, name: 'new.jpg', type: 'image/jpeg' })
    expect(status).toBe(200)
    expect(asked()).toEqual([`PUT ${json.doc.filename}`, `DELETE ${doc.filename}`])
    expect(images.has(doc.filename)).toBe(false)
    const res = await openUrl(json.doc.url)
    expect([res.status, res.headers.get('content-type'), res.bytes.equals(b)]).toEqual([200, 'image/jpeg', true])
    const old = await openUrl(doc.url)
    expect(old.status).toBe(404)
    notCached(old)
  })

  it('C4 a new file with the same name is served, and only one is kept', async () => {
    const name = `${word()}.png`
    const doc = await added(editor, { data: await png(), name })
    const b = await png()
    const { status, json } = await replace(editor, doc.id, { data: b, name })
    expect(status).toBe(200)
    await allOpen([json.doc], [b])
    expect([...images.keys()].filter((k) => k.includes(name.slice(0, -4)))).toEqual([json.doc.filename])
  })

  it('C4 changing only the alt text touches no storage', async () => {
    const data = await png()
    const doc = await added(editor, { data })
    imageRequests.length = 0
    expect((await askJson(editor, 'PATCH', `/media/${doc.id}`, { alt: 'One' })).status).toBe(200)
    expect((await ask(editor, 'PATCH', `/media/${doc.id}`, form({ alt: 'Two' }))).status).toBe(200) // as the admin panel saves
    expect((await askJson(editor, 'PATCH', `/media?where[id][equals]=${doc.id}`, { alt: 'Three' })).status).toBe(200)
    expect((await sql.row(doc.id)).alt).toBe('Three')
    // Several rows at once, as JSON and as the admin panel sends it.
    const other = await added(editor, { data })
    imageRequests.length = 0
    const both = `/media?where[id][in]=${doc.id},${other.id}`
    for (const [alt, send] of [['Four', () => askJson(editor, 'PATCH', both, { alt: 'Four' })], ['Five', () => ask(editor, 'PATCH', both, form({ alt: 'Five' }))]] as const) {
      expect((await send()).status).toBe(200)
      for (const { id } of [doc, other]) expect((await sql.row(id)).alt).toBe(alt)
    }
    expect(asked()).toEqual([])
    expect((await sql.row(doc.id)).filename).toBe(doc.filename)
    await allOpen([doc], [data])
  })

  it("C4 an Admin's delete removes the object, alone or several at once", async () => {
    const docs = [await added(editor, { data: await png() }), await added(editor, { data: await png() }), await added(editor, { data: await png() })]
    const other = await added(editor, { data: await png() })
    expect((await ask(admin, 'DELETE', `/media/${docs[0].id}`)).status).toBe(200)
    expect((await ask(admin, 'DELETE', `/media?where[id][in]=${docs[1].id},${docs[2].id}`)).status).toBe(200)
    for (const d of docs) {
      expect(images.has(d.filename)).toBe(false)
      expect(await sql.row(d.id)).toBeUndefined()
      const gone = await openUrl(d.url, {}, editor)
      expect(gone.status).toBe(404)
      notCached(gone)
    }
    expect(images.has(other.filename)).toBe(true)
  })
})

describe('storage that fails', () => {
  const FAULTS: [string, (methods?: string[]) => unknown][] = [
    ['refuses', (methods) => breakImages({ status: 403, code: 'AccessDenied', methods })],
    ['answers 500', (methods) => breakImages({ status: 500, code: 'InternalError', methods })],
  ]
  const DOWN: [string, (methods?: string[]) => unknown][] = [...FAULTS, ['is not there', () => stopImages()]]

  it.each(DOWN)('E3 it %s: an upload fails and leaves no row and no file', async (_, fail) => {
    const before = bucket()
    const alt = word()
    await fail()
    const res = await add(editor, { data: await png() }, { alt })
    expect(res.status).toBeGreaterThanOrEqual(500)
    await mendImages()
    expect(await sql.byAlt(alt)).toEqual([])
    expect(bucket()).toEqual(before)
    expect(onDisk()).toEqual([])
  })

  it.each(DOWN)('E3 it %s: replacing fails and the old image stays', async (_, fail) => {
    const data = await png()
    const doc = await added(editor, { data })
    await fail()
    expect((await replace(editor, doc.id, { data: await png() })).status).toBeGreaterThanOrEqual(500)
    await mendImages()
    expect((await sql.row(doc.id)).filename).toBe(doc.filename)
    await allOpen([doc], [data])
  })

  it.each(FAULTS)('E3 it %s for the removal of the old file only: the row still opens an image', async (_, fail) => {
    const [a, b] = [await png(), await png()]
    const doc = await added(editor, { data: a })
    await fail(['DELETE'])
    await replace(editor, doc.id, { data: b })
    await mendImages()
    await allOpen([await sql.row(doc.id)], [a, b])
  })

  it.each(DOWN)('E3 it %s: replacing several rows at once is refused before storage is asked', async (_, fail) => {
    const files = [await png(), await png()]
    const docs = [await added(editor, { data: files[0] }), await added(editor, { data: files[1] })]
    const next = await png()
    await fail(['PUT'])
    await refusedForSeveral(docs, files, next)
  })

  it.each(DOWN)('E3 it %s: opening an image is a 5xx, not kept by a cache', async (_, fail) => {
    const doc = await added(editor, { data: await png() })
    await show(payload, doc.id)
    await fail()
    const res = await openUrl(doc.url)
    expect(res.status).toBeGreaterThanOrEqual(500)
    notCached(res)
  })

  it.each(FAULTS)('E3 it %s only once the image is being read: still a 5xx, not kept by a cache', async (_, fail) => {
    const doc = await added(editor, { data: await png() })
    await show(payload, doc.id)
    await fail(['GET'])
    for (const headers of [{}, { range: 'bytes=0-1' }]) {
      const res = await openUrl(doc.url, headers as Record<string, string>)
      expect(res.status).toBeGreaterThanOrEqual(500)
      notCached(res)
    }
  })

  it.each(DOWN)('E3 it %s: a delete still removes the row, and logs an error', async (_, fail) => {
    const doc = await added(editor, { data: await png() })
    await fail()
    const error = vi.spyOn(payload.logger, 'error')
    try {
      expect((await ask(admin, 'DELETE', `/media/${doc.id}`)).status).toBe(200)
      expect(error).toHaveBeenCalled()
    } finally {
      error.mockRestore()
    }
    expect(await sql.row(doc.id)).toBeUndefined()
  })
})

describe('one file, one row', () => {
  it('E8 replacing several rows with one file is refused with 400: no storage request, no row changed', async () => {
    const files = [await png(), await png()]
    const docs = [await added(editor, { data: files[0] }), await added(editor, { data: files[1] })]
    await refusedForSeveral(docs, files, await png())
    await refusedForSeveral([docs[0]], [files[0]], await png()) // one row found by `where` is the same request
  })

  const json = { 'content-type': 'application/json' }
  it.each([
    ['as the admin panel asks', '', () => '{}', json],
    ['with a trimmed answer', '?select[alt]=true', () => '{}', json],
    ['with another file in the request', '', async () => form({}, { data: await png() }), {}],
  ])('E8 duplicating %s is refused: no new row, no storage request', async (_, query, body, more) => {
    const [data, alt] = [await png(), word()]
    const doc = await added(editor, { data }, { alt })
    const [before, rows] = [bucket(), await sql.all()]
    imageRequests.length = 0
    for (const who of [editor, admin]) expect([400, 404]).toContain((await ask(who, 'POST', `/media/${doc.id}/duplicate${query}`, await body(), more)).status) // 404: Payload takes the route away
    expect(asked()).toEqual([])
    expect(bucket()).toEqual(before)
    expect(await sql.all()).toEqual(rows)
    await allOpen([doc], [data])
  })
})

it('C5 the migration adds its columns to a table with an image in it and keeps the row; down takes them away again', async () => {
  const transactionID = (await payload.db.beginTransaction())!
  try {
    const { db } = (payload.db as unknown as PostgresAdapter).sessions[transactionID]
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    const run = async <T>(text: string) => (await db.execute(text)).rows as T[]
    const columns = async () => (await run<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'media'`)).map((r) => r.c)
    const added = ['prefix', '_objectkey']
    expect(await columns()).toEqual(expect.arrayContaining(added))
    // Down, newest first, until the table is as it was before this feature.
    const undone: typeof migrations = []
    while ((await columns()).some((c) => added.includes(c))) {
      const last = migrations[migrations.length - 1 - undone.length]
      expect(last, 'no migration takes the columns away').toBeDefined()
      await last.down({ db, payload, req } as never)
      undone.unshift(last)
    }
    const alt = word()
    await run(`INSERT INTO media (alt, filename, url, mime_type, filesize, width, height) VALUES ('${alt}', '${alt}.png', '/api/media/file/${alt}.png', 'image/png', 70, 1, 1)`)
    await run('SET CONSTRAINTS ALL IMMEDIATE') // the site's version triggers, which would block the ALTER TABLE
    for (const m of undone) await m.up({ db, payload, req } as never)
    expect(await columns()).toEqual(expect.arrayContaining(added))
    expect(await run(`SELECT filename, url, mime_type, filesize::int FROM media WHERE alt = '${alt}'`)).toEqual([{ filename: `${alt}.png`, url: `/api/media/file/${alt}.png`, mime_type: 'image/png', filesize: 70 }])
    const { docs } = await payload.find({ collection: 'media', where: { alt: { equals: alt } }, req, user: staff(uid(), 'editor') as never, overrideAccess: false })
    expect(docs[0]).toMatchObject({ alt, filename: `${alt}.png`, url: `/api/media/file/${alt}.png` }) // and the address is as before
  } finally {
    await payload.db.rollbackTransaction(transactionID)
  }
})

it('C5 a row from before the migration serves, replaces and deletes like a new one', async () => {
  const [a, b, alt] = [await png(), await png(), word()]
  images.set(`${alt}.png`, { body: a, type: 'image/png', modified: new Date() })
  for (const prefix of [null, '']) {
    const [{ id }] = await sql.q(`INSERT INTO media (alt, filename, url, mime_type, filesize, prefix) VALUES ($1, $2, $3, 'image/png', 70, $4) RETURNING id`, [alt, `${alt}.png`, `/api/media/file/${alt}.png`, prefix])
    images.set(`${alt}.png`, { body: a, type: 'image/png', modified: new Date() })
    await allOpen([{ url: `/api/media/file/${alt}.png` }], [a])
    const { status, json } = await replace(editor, id, { data: b })
    expect(status).toBe(200)
    await allOpen([json.doc], [b])
    expect(images.has(`${alt}.png`)).toBe(false)
    await op(payload, 'delete', 'media', {}, { id })
    expect(images.has(json.doc.filename)).toBe(false)
  }
})
