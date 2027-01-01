import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applicant, staffBrowser } from './applications.helpers'
import { askLink, keyFor, put } from './documents.helpers'
import { asked, breakImages, imageHost, imageRequests, images, mendImages, stopImages } from './fakeImages'
import { objects, seen } from './fakeS3'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { add, added, ask, askJson, bucket, db, EDITS, form, logOf, notCached, onDisk, open, openUrl, png, PRIVATE, replace, show, word, writes } from './images.helpers'
import { document, make, PartnerPage, withSettings } from './public.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

type Staff = Awaited<ReturnType<typeof staffBrowser>>
let payload: Payload
let editor: Staff
let admin: Staff
let restore: () => Promise<void>
let sql: ReturnType<typeof db>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  ;[editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
  sql = db(payload)
})
beforeEach(() => void (imageRequests.length = seen.length = 0))
afterEach(mendImages)
afterAll(async () => {
  await restore()
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

// A student or company person's cookie as a Browser.
const person = async (kind: 'student' | 'company') => {
  const browser = new Browser()
  const [name, value] = (await applicant(payload, { kind })).cookie.split('=')
  browser.jar.set(name, value)
  return browser
}
const halfway = async (role: 'admin' | 'editor') => {
  const browser = await staffBrowser(payload, role)
  browser.jar.clear()
  expect((await browser.login(browser.email)).status).toBe(200) // the password, not the 2-step
  return browser
}

describe('who may write', () => {
  it('S1 everyone who is not an Admin or Editor with 2-step is refused, and the bucket and the table stay as they were', async () => {
    const doc = await added(editor, { data: await png() })
    const others: [string, Browser | null][] = [['a visitor', null], ['a student', await person('student')], ['a company person', await person('company')]]
    for (const role of ['adviser', 'sales', 'builder', 'teacher', 'fineanswer'] as const) others.push([role, await staffBrowser(payload, role)])
    for (const role of ['admin', 'editor'] as const) others.push([`${role} without 2-step`, await halfway(role)])
    const [before, rows] = [bucket(), await sql.all()]
    imageRequests.length = 0
    const file = { data: await png() }
    for (const [name, who] of others) {
      const answers = {
        upload: await add(who, file),
        replace: await replace(who, doc.id, file),
        'replace several': await ask(who, 'PATCH', `/media?where[id][equals]=${doc.id}`, form({ alt: 'x' }, file)),
        rename: await askJson(who, 'PATCH', `/media/${doc.id}`, { alt: 'x' }),
        duplicate: await askJson(who, 'POST', `/media/${doc.id}/duplicate`, {}),
        delete: await ask(who, 'DELETE', `/media/${doc.id}`),
        'delete several': await ask(who, 'DELETE', `/media?where[id][equals]=${doc.id}`),
      }
      // Copies and changes of several rows may be closed for everyone, which can be said (400, or 404 for a route that is gone) before asking who it is.
      for (const [what, { status }] of Object.entries(answers)) expect(/several|duplicate/.test(what) ? [400, 401, 403, 404] : [401, 403], `${name}: ${what} answered ${status}`).toContain(status)
    }
    expect(writes()).toEqual([])
    expect(bucket()).toEqual(before)
    expect(await sql.all()).toEqual(rows)
    expect(onDisk()).toEqual([])
  })

  it('S1 an Editor uploads and replaces but does not delete; an Admin does all three', async () => {
    for (const who of [editor, admin]) {
      const doc = await added(who, { data: await png() })
      expect((await replace(who, doc.id, { data: await png() })).status).toBe(200)
      const { filename } = await sql.row(doc.id)
      const may = who === admin
      expect((await ask(who, 'DELETE', `/media/${doc.id}`)).status).toBe(may ? 200 : 403)
      if (!may) expect([403, 200]).toContain((await ask(who, 'DELETE', `/media?where[id][equals]=${doc.id}`)).status)
      expect(images.has(filename)).toBe(!may)
      expect(Boolean(await sql.row(doc.id))).toBe(!may)
    }
  })
})

describe('the file address', () => {
  it('S2 no spelling of it reaches another object, a student document or a file on disk', async () => {
    const secret = await png() // everything a trick could reach has these bytes
    const doc = await added(editor, { data: await png(), name: `${word()}.png` })
    await show(payload, doc.id)
    const own = images.get(doc.filename)!.body
    const at = new Date()
    for (const key of ['evil/secret.png', 'secret.png', `evil/${doc.filename}`, `docs/${doc.filename}`]) images.set(key, { body: secret, type: 'image/png', modified: at })
    for (const key of ['docs/a1/paper.pdf', 'paper.pdf', doc.filename]) objects.set(key, { body: secret, type: 'application/pdf', tags: { GuardDutyMalwareScanStatus: 'NO_THREATS_FOUND' }, modified: at })
    mkdirSync(process.env.MEDIA_DIR!, { recursive: true })
    writeFileSync(path.join(process.env.MEDIA_DIR!, 'disk.png'), secret)
    writeFileSync(path.join(process.env.MEDIA_DIR!, '..', 'outside.png'), secret)
    const name = doc.filename
    const base = path.basename(process.env.MEDIA_DIR!)
    try {
      for (const address of [
        'secret.png', 'secret.png?prefix=', 'secret.png?prefix=evil', 'evil%2Fsecret.png', 'evil/secret.png', 'evil%252Fsecret.png', '%2Fsecret.png', './secret.png', '.%2Fsecret.png', 'x%2F..%2Fsecret.png', '..%5Csecret.png',
        'disk.png', 'disk.png?prefix=', `..%2F${base}%2Fdisk.png`, '..%2Foutside.png', '%2e%2e%2foutside.png', '%2e%2e%5coutside.png', '..%2F..%2F..%2F..%2Fetc%2Fpasswd', '..%2Fpackage.json', '%00', 'secret.png%00',
        'paper.pdf', 'docs%2Fa1%2Fpaper.pdf', '..%2Fstudent-docs%2Fpaper.pdf', 'paper.pdf?prefix=docs%2Fa1', 'paper.pdf?prefix=..%2F..%2Fstudent-docs',
        `${name}?prefix=evil`, `${name}?prefix=docs`, `${name}?prefix=..`, `${name}?prefix=%2Fevil`, `${name}?prefix=evil&prefix=docs`, `${name}?prefix[]=evil`, `evil%2F${name}`,
      ]) {
        const res = await open(address)
        expect(res.bytes.equals(secret), `${address} opened another file`).toBe(false)
        expect(res.text, address).not.toMatch(/root:|"dependencies"/)
        if (res.status === 200) expect(res.bytes.equals(own), `${address} opened something`).toBe(true)
        else {
          expect(res.status, address).toBeGreaterThanOrEqual(400)
          notCached(res, address)
        }
      }
      expect(imageRequests.filter((r) => r.method === 'GET' && r.key !== name).map((r) => r.key), 'only the image itself was read').toEqual([])
      expect(seen, 'the bucket of student documents was not asked').toEqual([])
      expect((await open(name)).bytes.equals(own)).toBe(true)
    } finally {
      for (const key of ['evil/secret.png', 'secret.png', `evil/${name}`, `docs/${name}`]) images.delete(key)
      for (const key of ['docs/a1/paper.pdf', 'paper.pdf', name]) objects.delete(key)
      rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
      rmSync(path.join(process.env.MEDIA_DIR!, '..', 'outside.png'), { force: true })
    }
  })
})

describe('uploads past the server', () => {
  it('S3 there is no upload link for images, whoever asks', async () => {
    const link = { collectionSlug: 'media', filename: 'a.png', mimeType: 'image/png', filesize: 70 }
    for (const who of [null, editor, admin, await staffBrowser(payload, 'adviser')]) {
      for (const at of ['/storage-s3-generate-signed-url', '/storage-s3-generate-signed-url-1']) {
        const res = await askJson(who, 'POST', at, link)
        expect(res.status, at).toBeGreaterThanOrEqual(400)
        expect(res.status, at).toBeLessThan(500)
        expect(res.text).not.toMatch(/X-Amz|https?:/)
      }
    }
    expect(asked()).toEqual([])
  })

  it('S3 a made-up or borrowed receipt makes no row, changes none, and reads nothing back', async () => {
    const victim = await added(editor, { data: await png() })
    // A real receipt, for a student document this Admin really put in the other bucket.
    const real = (await askLink(admin)).json
    expect((await put(real)).ok).toBe(true)
    const { filename } = victim
    const receipts: [string, object][] = [
      ['no receipt', { filename, mimeType: 'image/png', size: 70 }],
      ['an empty one', { filename, mimeType: 'image/png', size: 70, clientUploadContext: {} }],
      ['a place without a receipt', { filename, mimeType: 'image/png', size: 70, clientUploadContext: { prefix: '', _objectKey: '' } }],
      ['a made-up one', { filename, mimeType: 'image/png', size: 70, clientUploadContext: { signedReceipt: 'e30.e30', prefix: '' } }],
      ['one of a student document', { filename: real.filename, mimeType: 'image/png', size: 70, clientUploadContext: real.clientUploadContext }],
      ['that, naming the other collection', { filename: real.filename, mimeType: 'image/png', size: 70, collectionSlug: 'student-documents', clientUploadContext: real.clientUploadContext }],
    ]
    const rows = await sql.all()
    const before = bucket()
    imageRequests.length = seen.length = 0
    for (const who of [admin, editor, null]) {
      for (const [name, file] of receipts) {
        for (const [method, at] of [['POST', '/media'], ['PATCH', `/media/${victim.id}`]]) {
          const f = new FormData()
          f.append('file', JSON.stringify(file))
          f.append('_payload', JSON.stringify({ alt: 'receipt' }))
          expect((await ask(who, method, at, f)).status, `${method} ${name}`).toBeGreaterThanOrEqual(400)
        }
      }
    }
    expect(asked()).toEqual([])
    expect(seen).toEqual([])
    expect(await sql.all()).toEqual(rows)
    expect(bucket()).toEqual(before)
    objects.delete(keyFor(real))
  })
})

it('S5 no key, secret, bucket name or storage address in any answer, page or log line, also when storage fails', async () => {
  const answers: [string, string][] = []
  const keep = (what: string, res: Awaited<ReturnType<typeof ask>>) => void answers.push([what, `${JSON.stringify([...res.headers])} ${res.text}`])
  const lines = await logOf(payload, async () => {
    for (const [name, fail] of [
      ['all well', () => undefined],
      ['refused', () => breakImages({ status: 403, code: 'AccessDenied' })],
      ['no such bucket', () => breakImages({ status: 404, code: 'NoSuchBucket' })],
      ['a 500', () => breakImages({ status: 500, code: 'InternalError' })],
      ['nobody there', stopImages],
    ] as [string, () => unknown][]) {
      const doc = await added(editor, { data: await png() })
      const p = await make(payload, 'partners', { name: `Logo ${word()}`, slug: `l-${word()}`, website: 'https://l.test.invalid', logoPermissionOn: '2026-01-05T12:00:00.000Z', logo: doc.id })
      await fail()
      keep(`${name}: open`, await openUrl(doc.url))
      keep(`${name}: range`, await openUrl(doc.url, { range: 'bytes=999999-' }))
      keep(`${name}: row`, await ask(null, 'GET', `/media/${doc.id}`))
      keep(`${name}: list, as an Admin`, await ask(admin, 'GET', '/media?limit=5&sort=-createdAt'))
      answers.push([`${name}: page`, await document(PartnerPage, { params: { slug: p.slug }, searchParams: {} })])
      keep(`${name}: upload`, await add(editor, { data: await png() }))
      keep(`${name}: replace`, await replace(editor, doc.id, { data: await png() }))
      keep(`${name}: replace several`, await ask(editor, 'PATCH', `/media?where[id][equals]=${doc.id}`, form({ alt: 'x' }, { data: await png() })))
      keep(`${name}: duplicate`, await askJson(editor, 'POST', `/media/${doc.id}/duplicate`, {}))
      const other = await sql.row(doc.id)
      await payload.db.pool.query('UPDATE partners SET logo_id = NULL WHERE logo_id = $1', [doc.id])
      keep(`${name}: delete`, await ask(admin, 'DELETE', `/media/${other.id}`))
      await mendImages()
    }
  })
  expect(lines.length, 'the failures were logged').toBeGreaterThan(3)
  for (const [what, text] of answers) expect(text, what).not.toMatch(PRIVATE())
  expect(lines.filter((line) => PRIVATE().test(line)).map((line) => line.slice(0, 600))).toEqual([])
})

// 507 and not 500: our own answers are 500 too, and a match must be storage's own.
it.each([
  ['refuses', () => breakImages({ status: 403, code: 'AccessDenied' }), /AccessDenied|\b403\b/],
  ['is full', () => breakImages({ status: 507, code: 'InsufficientStorage' }), /InsufficientStorage|\b507\b/],
  ['is not there', stopImages, /ECONNREFUSED/],
] as [string, () => unknown, RegExp][])('S5 storage %s: the log still says what kind of failure it was, for every action', async (_, fail, kind) => {
  const [doc, file] = [await added(editor, { data: await png() }), await png()]
  await fail()
  const actions: [string, () => Promise<unknown>][] = [
    ['open', () => openUrl(doc.url, {}, editor)],
    ['upload', () => add(editor, { data: file })],
    ['replace', () => replace(editor, doc.id, { data: file })],
    ['delete', () => ask(admin, 'DELETE', `/media/${doc.id}`)],
  ]
  for (const [what, act] of actions) {
    const lines = await logOf(payload, async () => void (await act()))
    expect(lines.some((line) => kind.test(line)), `${what}: ${lines.join('').slice(0, 900) || 'nothing logged'}`).toBe(true)
  }
})

it('S6 an SVG, HTML, PDF or GIF file is refused under any name and claimed type, with nothing stored', async () => {
  const doc = await added(editor, { data: await png() })
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>alert(1)</script></svg>'
  const files: [string, Buffer][] = [
    ['SVG', Buffer.from(svg)],
    ['SVG with nothing bad in it', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8"/></svg>')],
    ['SVG with an XML line', Buffer.from(`<?xml version="1.0"?>\n${svg}`)],
    ['HTML', Buffer.from('<!doctype html><html><body><script>alert(1)</script></body></html>')],
    ['HTML after a comment', Buffer.from('<!-- PNG --><script>alert(1)</script>')],
    ['PDF', Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n')],
    ['GIF', Buffer.from('R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==', 'base64')],
    ['nothing', Buffer.alloc(0)],
  ]
  const before = bucket()
  const alt = word()
  imageRequests.length = 0
  for (const [kind, data] of files) {
    for (const name of ['a.svg', 'a.html', 'a.pdf', 'a.png', 'a.jpg', 'a.webp', 'a.png.svg', 'a', '.png']) {
      for (const type of ['image/svg+xml', 'text/html', 'application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'IMAGE/PNG', 'image/png; x=y', 'application/octet-stream']) {
        const { status } = await add(editor, { data, name, type }, { alt })
        expect(status, `${kind} as ${name}, ${type}`).toBeGreaterThanOrEqual(400)
        expect(status, `${kind} as ${name}, ${type}`).toBeLessThan(500)
      }
    }
    expect((await replace(editor, doc.id, { data, name: 'a.png', type: 'image/png' })).status, `replace with ${kind}`).toBeGreaterThanOrEqual(400)
  }
  expect(writes()).toEqual([])
  expect(bucket()).toEqual(before)
  expect(await sql.byAlt(alt)).toEqual([])
  expect((await sql.row(doc.id)).filename).toBe(doc.filename)
  expect(onDisk()).toEqual([])
})

it('a kind of picture that does not fit is refused with the kinds that do, on a new and on an old image (C13)', async () => {
  const heic = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.alloc(4), Buffer.from('mif1heic')]) // what an iPhone writes first
  const doc = await added(editor, { data: await png() })
  for (const [data, name, type] of [[heic, 'IMG_0001.HEIC', 'image/heic'], [Buffer.from('GIF89a' + '\0'.repeat(40)), 'a.gif', 'image/gif'], [Buffer.from('words'), 'a.txt', 'text/plain']] as const)
    for (const res of [await add(editor, { data, name, type }), await replace(editor, doc.id, { data, name, type })]) {
      expect(res.status, name).toBe(400)
      expect(res.json.errors[0].data.errors, name).toEqual([{ path: 'file', message: 'This kind of file cannot be used. Save the picture as PNG, JPG or WebP, and choose it again.' }])
    }
})

describe('S7 the caller does not choose where a file goes', () => {
  const tricks = (victim: string): [string, object][] => [
    ['prefix', { prefix: 'evil' }],
    ['prefix up', { prefix: '../student-docs' }],
    ['_objectKey', { _objectKey: 'evil' }],
    ['filename', { filename: victim }],
    ['filename with a folder', { filename: 'evil/x.png' }],
    ['filename up', { filename: '../x.png' }],
    ['url', { url: 'https://evil.test.invalid/x.png' }],
    ['url of another', { url: `/api/media/file/${victim}` }],
    ['all of them', { prefix: 'evil', _objectKey: 'evil', filename: victim, url: 'https://evil.test.invalid/x.png' }],
  ]
  // The row points at its own file, at the top of the bucket, and says so with our own address.
  const inPlace = async (id: string, data: Buffer, what: string) => {
    const row = await sql.row(id)
    expect([row.prefix || null, row._objectkey || null], what).toEqual([null, null])
    expect(row.url, what).toBe(`/api/media/file/${row.filename}`)
    expect(images.get(row.filename)?.body.equals(data), what).toBe(true)
    const shown = (await ask(editor, 'GET', `/media/${id}`)).json
    expect(shown.url, what).toBe(row.url)
    expect((await openUrl(shown.url, {}, editor)).bytes.equals(data), what).toBe(true)
    return row.filename
  }

  it('S7 when uploading, replacing or only changing the text', async () => {
    const theirs = await png()
    const victim = await added(editor, { data: theirs })
    for (const [what, fields] of tricks(victim.filename)) {
      const keys = new Set(images.keys())
      const [data, alt] = [await png(), word()]
      const { status } = await add(editor, { data }, { alt, ...fields })
      const [row] = await sql.byAlt(alt)
      if (status !== 201) {
        expect(status, what).toBeLessThan(500)
        expect(row, what).toBeUndefined()
      } else expect([...images.keys()].filter((k) => !keys.has(k)), what).toEqual([await inPlace(row.id, data, `upload, ${what}`)])

      const mine = await added(editor, { data })
      expect((await askJson(editor, 'PATCH', `/media/${mine.id}`, { alt, ...fields })).status, what).toBeLessThan(500)
      expect(await inPlace(mine.id, data, `text, ${what}`)).toBe(mine.filename)
      const next = await png()
      const replaced = await replace(editor, mine.id, { data: next }, fields)
      expect(replaced.status, what).toBeLessThan(500)
      await inPlace(mine.id, replaced.status === 200 ? next : data, `replace, ${what}`)
      await ask(editor, 'PATCH', `/media?where[id][equals]=${mine.id}`, form(fields)).then((r) => expect(r.status, what).toBeLessThan(500))
      await inPlace(mine.id, replaced.status === 200 ? next : data, `several, ${what}`)
      // Deleting my row does not take the other's file with it.
      expect((await ask(admin, 'DELETE', `/media/${mine.id}`)).status).toBe(200)
      expect(images.get(victim.filename)?.body.equals(theirs), what).toBe(true)
    }
    expect([...images.keys()].filter((k) => k.includes('/') || k.includes('evil'))).toEqual([])
  })

  // With an edit in the address Payload would fetch the image from the site itself, change it and store it again, with no file
  // sent. So here the app really listens, and may be reached: Payload fetches nothing from a private address, which only a test has.
  it('S7 an edit in the address or the body of a text change stores nothing again', async () => {
    const data = await png()
    const server = createServer((req, res) => {
      const more = Object.fromEntries(Object.entries(req.headers).filter((h): h is [string, string] => typeof h[1] === 'string'))
      void ask(null, 'GET', (req.url ?? '').replace(/^\/api/, ''), undefined, more).then((a) => res.writeHead(a.status, Object.fromEntries(a.headers)).end(a.bytes))
    })
    await new Promise<void>((resolve) => server.listen(0, 'localhost', resolve))
    const origin = `http://localhost:${(server.address() as AddressInfo).port}`
    const upload = payload.collections.media.config.upload as { skipSafeFetch?: unknown }
    const before = upload.skipSafeFetch
    upload.skipSafeFetch = true
    try {
      for (const query of EDITS) {
        const doc = await added(editor, { data })
        await show(payload, doc.id) // the site fetches it as a visitor
        const alt = word()
        for (const [fields, address] of [[{ alt }, query], [{ alt, focalX: 10, focalY: 90 }, query], [{ alt, focalX: 10, focalY: 90 }, '']] as const) {
          const [kept, row] = [bucket(), await sql.row(doc.id)]
          imageRequests.length = 0
          for (const send of [
            () => ask(editor, 'PATCH', `/media/${doc.id}?${address}`, JSON.stringify(fields), { 'content-type': 'application/json' }, origin),
            () => ask(editor, 'PATCH', `/media/${doc.id}?${address}`, form(fields), {}, origin), // as the admin panel saves
            () => ask(editor, 'PATCH', `/media?where[id][equals]=${doc.id}&${address}`, JSON.stringify(fields), { 'content-type': 'application/json' }, origin),
          ]) {
            const { status } = await send()
            expect(status, address).toBeLessThan(500)
            expect(asked(), address).toEqual([])
            expect(bucket(), address).toEqual(kept)
            const { filename, url, filesize, prefix, _objectkey } = await sql.row(doc.id)
            expect({ filename, url, filesize, prefix, _objectkey }, address).toEqual({ filename: row.filename, url: row.url, filesize: row.filesize, prefix: row.prefix, _objectkey: row._objectkey })
          }
        }
      }
    } finally {
      upload.skipSafeFetch = before
      server.closeAllConnections()
      server.close()
    }
  })

  it('S7 an address in place of a file makes no row and fetches nothing', async () => {
    const victim = await added(editor, { data: await png() })
    imageRequests.length = 0
    for (const url of [victim.url, 'http://127.0.0.1:1/x.png', `http://${imageHost()}/x.png`, 'https://evil.test.invalid/x.png']) {
      const alt = word()
      expect((await askJson(editor, 'POST', '/media', { alt, filename: victim.filename, url, mimeType: 'image/png' })).status, url).toBeGreaterThanOrEqual(400)
      expect(await sql.byAlt(alt)).toEqual([])
    }
    expect(asked()).toEqual([])
  })
})
