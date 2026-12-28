import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { checkScans } from '../src/documents/jobs'
import { MAX_BYTES, MAX_FILES } from '../src/documents/limits'
import { waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { askLink, keyFor, open, PDF, put, randomName, raw, record, removeDoc, scan, upload, type Who } from './documents.helpers'
import { objects, seen } from './fakeS3'
import { payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let adviser: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  adviser = await staffBrowser(payload, 'adviser')
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const row = async (id: string) => (await q('SELECT * FROM student_documents WHERE id = $1', [id]))[0]
const clean = async (key: string) => {
  scan(key)
  await checkScans(payload)
}
// Reads of the object itself (not of its tags) the fake S3 saw.
const readsOf = (key: string) => seen.filter((r) => r.startsWith('GET') && r.includes(key) && !r.includes('?tagging'))

describe('who may do what', () => {
  it('every role on every operation, the upload link, the delete endpoint and the file route', async () => {
    const s = await applicant(payload)
    const [other, company] = [await applicant(payload), await applicant(payload, { kind: 'company' })]
    const application = await s.start()
    const doc = await upload(s, application)
    await clean(doc.key)
    const admin = await staffBrowser(payload, 'admin')
    const [editor, sales, builder] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'builder')]
    const halfway = await staffBrowser(payload, 'adviser')
    halfway.jar.clear()
    expect((await halfway.login(halfway.email)).status).toBe(200) // the password, not the 2-step

    // [read one, list, change, Payload's delete, upload link, open the file, delete endpoint on someone else's file]
    const NONE = [403, 403, 403, 403, 403, 403, 403]
    const cases: [string, Who, number[]][] = [
      ['anonymous', null, [403, 403, 403, 403, 401, 403, 401]],
      ['owner', s, [200, 200, 403, 403, 200, 302, 0]],
      ['other student', other, [404, 200, 403, 403, 200, 403, 404]],
      ['company', company, NONE],
      ['adviser', adviser, [200, 200, 403, 403, 200, 302, 0]],
      ['admin', admin, [200, 200, 403, 403, 200, 302, 0]],
      ['adviser with the password only', halfway, NONE],
      ['editor', editor, NONE],
      ['sales', sales, NONE],
      ['builder', builder, NONE],
    ]
    const PATCH = { filename: 'other.pdf', _objectKey: 'elsewhere', prefix: 'public', mimeType: 'text/html', filesize: 1, scanStatus: 'clean', student: other.id, originalName: 'x', docType: 'cv' }
    for (const [who, as, want] of cases) {
      const got = [
        await raw(as, 'GET', `/student-documents/${doc.id}`),
        await raw(as, 'GET', '/student-documents'),
        await raw(as, 'PATCH', `/student-documents/${doc.id}`, JSON.stringify(PATCH), { 'content-type': 'application/json' }),
        await raw(as, 'DELETE', `/student-documents/${doc.id}`),
        await askLink(as, as === admin || as === adviser ? { filename: 'Name.pdf' } : {}),
        await open(as, doc.filename),
        want[6] ? await removeDoc(as, doc.id) : { status: 0, json: null },
      ]
      expect(got.map((g) => g.status), who).toEqual(want)
      if (who === 'other student') expect(got[1].json.docs).toEqual([])
      if (who === 'owner') expect(got[1].json.docs.map((d: { id: string }) => d.id)).toEqual([doc.id])
      if (who === 'owner') expect(got[0].json).not.toHaveProperty('uploadedByUser') // which staff member, for staff only
    }
    expect(await row(doc.id)).toMatchObject({ filename: doc.filename, prefix: 'docs', mime_type: 'application/pdf', scan_status: 'clean', student_id: s.id, original_name: 'My passport.pdf' })
    expect(objects.has(doc.key)).toBe(true)
  })

  it('Advisers and Admins delete any file, also after sending; a student only before, or one that failed the scan', async () => {
    const s = await applicant(payload)
    const sent = await s.sent()
    const [kept, failed, byStaff] = [await upload(s, sent), await upload(s, sent), await upload(s, sent)]
    scan(failed.key, 'THREATS_FOUND')
    await checkScans(payload)
    expect((await removeDoc(s, kept.id)).status).toBe(409)
    expect(await row(kept.id)).toBeTruthy()
    expect((await removeDoc(s, failed.id)).status).toBe(200)
    expect((await removeDoc(adviser, byStaff.id)).status).toBe(200)
    expect(objects.has(byStaff.key)).toBe(false)
    expect((await removeDoc(s, 'not-an-id')).status).toBe(404)
    expect((await removeDoc(s, crypto.randomUUID())).status).toBe(404)
  })

  it('a page made for another student refuses the link, the create and the delete', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    const doc = await upload(s, application)
    const other = { 'x-iec-student': crypto.randomUUID() }
    const json = { 'content-type': 'application/json' }
    const link = (await askLink(s)).json
    expect((await raw(s, 'POST', '/storage-s3-generate-signed-url', JSON.stringify({ collectionSlug: 'student-documents', filename: randomName(), mimeType: 'application/pdf', filesize: 10 }), { ...json, ...other })).status).toBe(403)
    const form = new FormData()
    form.append('file', JSON.stringify({ filename: link.filename, mimeType: 'application/pdf', size: PDF.length, clientUploadContext: link.clientUploadContext }))
    form.append('_payload', JSON.stringify({ application, docType: 'cv' }))
    expect((await raw(s, 'POST', '/student-documents', form, other)).status).toBe(403)
    expect((await raw(s, 'POST', `/student-documents/${doc.id}/delete`, '{}', { ...json, ...other })).status).toBe(403)
    expect(await row(doc.id)).toBeTruthy()
  })
})

it('one person gets 60 upload links an hour, a student or an Adviser, and nobody else is held up', async () => {
  const [s, other] = [await applicant(payload), await applicant(payload)]
  const staff = await staffBrowser(payload, 'adviser')
  for (const who of [s, staff]) {
    const answers = await Promise.all(Array.from({ length: 65 }, () => askLink(who, { filename: 'Name.pdf' })))
    expect(answers.map((a) => a.status).sort()).toEqual([...Array(60).fill(200), ...Array(5).fill(429)])
    expect(answers.find((a) => a.status === 429)!.json).not.toHaveProperty('url')
  }
  expect((await askLink(other)).status).toBe(200)
})

it('GraphQL cannot create a document: the create needs a file sent through the link', async () => {
  const s = await applicant(payload)
  const application = await s.start()
  const b = new Browser()
  const at = s.cookie.indexOf('=')
  b.jar.set(s.cookie.slice(0, at), s.cookie.slice(at + 1))
  for (const who of [b, adviser]) {
    const { data, errors } = await who.graphql(`mutation { createStudentDocument(data: { application: "${application}", docType: cv, scanStatus: clean, originalName: "x" }) { id } }`)
    expect(data?.createStudentDocument ?? null).toBeNull()
    expect(JSON.stringify(errors)).toContain('Upload the file through the upload link')
  }
  expect(await q('SELECT 1 FROM student_documents WHERE application_id = $1', [application])).toEqual([])
})

describe('a file is never served before the scan says clean', () => {
  it('pending, infected and rejected files are refused to everyone, and the storage is never read', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    const [pending, infected, rejected] = [await upload(s, application), await upload(s, application), await upload(s, application)]
    scan(infected.key, 'THREATS_FOUND')
    scan(rejected.key, 'UNSUPPORTED')
    await checkScans(payload)
    seen.length = 0
    for (const f of [pending, infected, rejected]) {
      for (const who of [s, adviser]) expect((await open(who, f.filename)).status, f.filename).toBe(403)
      expect(readsOf(f.key)).toEqual([])
    }
    // The bucket refuses an untagged object even with a valid link (the bucket policy, doc 06 C11).
    expect((await fetch(`${process.env.DOCS_S3_ENDPOINT}/student-docs/${pending.key}`)).status).toBe(403)
    expect(await q('SELECT action FROM document_access_log WHERE document_id = ANY($1)', [[pending.id, infected.id, rejected.id]])).toEqual([{ action: 'upload' }, { action: 'upload' }, { action: 'upload' }])
  })

  it('the file route itself also refuses a file not clean, whatever the access rule let through', async () => {
    const s = await applicant(payload)
    const doc = await upload(s, await s.start())
    const [handler] = payload.collections['student-documents'].config.upload.handlers!
    const req = await createLocalReq({ user: { id: s.id, collection: 'accounts', kind: 'student' } as never }, payload)
    const pending = { ...(await payload.findByID({ collection: 'student-documents', id: doc.id, depth: 0 })) }
    for (const scanStatus of ['pending', 'infected', 'rejected']) {
      const res = (await handler(req, { doc: { ...pending, scanStatus } as never, headers: new Headers(), params: { collection: 'student-documents', filename: doc.filename } })) as unknown as Response
      expect(res.status, scanStatus).toBe(404)
    }
    expect(((await handler(req, { doc: undefined as never, headers: new Headers(), params: { collection: 'student-documents', filename: doc.filename } })) as unknown as Response).status).toBe(404)
    const other = await createLocalReq({ user: { id: crypto.randomUUID(), collection: 'accounts', kind: 'student' } as never }, payload)
    expect(((await handler(other, { doc: { ...pending, scanStatus: 'clean' } as never, headers: new Headers(), params: { collection: 'student-documents', filename: doc.filename } })) as unknown as Response).status).toBe(404)
    const halfway = await createLocalReq({ user: { id: adviser.id, collection: 'users', role: 'adviser', _strategy: 'local-jwt' } as never }, payload)
    expect(((await handler(halfway, { doc: { ...pending, scanStatus: 'clean' } as never, headers: new Headers(), params: { collection: 'student-documents', filename: doc.filename } })) as unknown as Response).status).toBe(404)
    expect(await q('SELECT action FROM document_access_log WHERE document_id = $1', [doc.id])).toEqual([{ action: 'upload' }])
  })

  it('a link is only for the file asked for, and lasts five minutes', async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const mine = await upload(s, await s.start())
    await clean(mine.key)
    const { location } = await open(s, mine.filename)
    const link = new URL(location!)
    expect(link.searchParams.get('X-Amz-Expires')).toBe('300')
    expect(decodeURIComponent(link.pathname)).toBe(`/student-docs/${mine.key}`)
    // Another student cannot open it, by its name or by any spelling of it.
    for (const name of [mine.filename, mine.filename.toUpperCase(), `../${mine.filename}`, `${mine.filename}?x=1`, '%2e%2e%2fsecret.pdf']) {
      expect([403, 404], name).toContain((await open(other, name)).status)
    }
    const stale = new Date(Date.now() - 5 * 60_000 - 1000).toISOString().replace(/[-:]|\.\d+/g, '')
    link.searchParams.set('X-Amz-Date', stale)
    expect((await fetch(link)).status).toBe(403)
  })
})

describe('what an upload may be', () => {
  it('the link: PDF only, 10 MB, a random name from a student, our collection and our folder', async () => {
    const s = await applicant(payload)
    const cases: [Record<string, unknown>, number][] = [
      [{ collectionSlug: 'media' }, 404],
      [{ collectionSlug: 'accounts' }, 404],
      [{ mimeType: 'text/html' }, 400],
      [{ filename: `${crypto.randomUUID()}.html` }, 400],
      [{ filename: 'x.pdf.html' }, 400],
      [{ filename: 42 }, 400],
      [{ filesize: MAX_BYTES + 1 }, 413],
      [{ filesize: 11 * 1024 * 1024 }, 413],
      [{ filesize: 0 }, 413],
      [{ filesize: -1 }, 413],
      [{ filesize: '100' }, 413],
      [{ filesize: 1.5 }, 413],
      [{ filesize: MAX_BYTES }, 200],
    ]
    for (const [more, want] of cases) expect((await askLink(s, more)).status, JSON.stringify(more)).toBe(want)
    for (const type of ['application/json', 'text/plain;charset=UTF-8']) {
      for (const bad of ['[]', 'null', '"x"', '{']) expect((await raw(s, 'POST', '/storage-s3-generate-signed-url', bad, { 'content-type': type })).status, `${type} ${bad}`).toBe(400)
    }
    for (const type of ['application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'text/html']) expect((await raw(s, 'POST', '/storage-s3-generate-signed-url', '{}', { 'content-type': type })).status, type).toBe(415)
    // As Payload's own admin upload sends it (S3ClientUploadHandler: a JSON string, so the browser says text/plain).
    const asAdmin = JSON.stringify({ collectionSlug: 'student-documents', filename: 'Offer letter.pdf', filesize: PDF.length, mimeType: 'application/pdf' })
    const plain = await raw(adviser, 'POST', '/storage-s3-generate-signed-url', asAdmin, { 'content-type': 'text/plain;charset=UTF-8' })
    expect(plain.status).toBe(200)
    expect(plain.json.filename).toMatch(/^[0-9a-f-]{36}\.pdf$/)
    expect((await raw(adviser, 'POST', '/storage-s3-generate-signed-url', JSON.stringify({ ...JSON.parse(asAdmin), filesize: MAX_BYTES + 1 }), { 'content-type': 'text/plain' })).status).toBe(413)
    // Our folder and a random name, whatever is asked for: a person's own file name stays in the row, out of the key.
    for (const who of [s, adviser]) {
      for (const filename of ['My passport.pdf', '../../public/x.pdf', 'a/b.pdf', `${'x'.repeat(300)}.pdf`]) {
        const link = await askLink(who, { docPrefix: '../public', filename })
        expect(link.json.filename, filename).toMatch(/^[0-9a-f-]{36}\.pdf$/)
        expect(keyFor(link.json), filename).toMatch(/^docs\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/)
      }
    }
    const link = await askLink(s)
    // The link is signed for the size and type asked, so S3 refuses another body. The fake does not check signatures; the
    // scan check compares the real size with the row's (test/integration.documents.test.ts).
    expect(new URL(link.json.url).searchParams.get('X-Amz-SignedHeaders')?.split(';')).toEqual(expect.arrayContaining(['content-length', 'content-type', 'host']))
  })

  it('an Adviser who opens a file and deletes it stays in the log, and so does a colleague', async () => {
    const s = await applicant(payload)
    const [colleague, admin] = [await staffBrowser(payload, 'adviser'), await staffBrowser(payload, 'admin')]
    const doc = await upload(s, await s.sent())
    await clean(doc.key)
    for (const who of [adviser, colleague, admin, s]) expect((await open(who, doc.filename)).status).toBe(302)
    expect((await removeDoc(adviser, doc.id)).status).toBe(200)
    expect((await removeDoc(adviser, doc.id)).status).toBe(404) // a second try takes nothing away either
    expect(await q('SELECT action, actor_user_id AS staff FROM document_access_log WHERE document_id = $1 ORDER BY id', [doc.id])).toEqual([
      ...[adviser, colleague, admin].map(({ id }) => ({ action: 'view', staff: id })),
      { action: 'delete', staff: adviser.id },
    ])
  })

  it('two files sent under the same name are both kept, each under its own key, and both open', async () => {
    const s = await applicant(payload)
    const application = await s.sent()
    const files = []
    for (let n = 0; n < 2; n++) {
      const link = (await askLink(adviser, { filename: 'Offer letter.pdf' })).json
      expect((await put(link)).ok).toBe(true)
      const made = await record(adviser, link, { application, docType: 'enrolment_proof' })
      expect(made.status).toBe(201)
      expect(made.json.doc.filename).toBe(link.filename) // Payload kept the name the file was stored under
      files.push({ id: made.json.doc.id as string, filename: link.filename as string, key: keyFor(link) })
    }
    for (const f of files) await clean(f.key)
    for (const f of files) {
      expect((await row(f.id)).scan_status).toBe('clean')
      expect((await open(s, f.filename)).status).toBe(302)
      expect((await row(f.id)).original_name).toBe('Enrolment proof.pdf') // no name given, so its kind
    }
  })

  it('a non-PDF renamed .pdf is rejected by the scan check and never opens', async () => {
    const s = await applicant(payload)
    const html = Buffer.from('<html><script>alert(1)</script></html>')
    const link = (await askLink(s, { filesize: html.length })).json
    expect((await put(link, html)).ok).toBe(true)
    const made = await record(s, link, { application: await s.start(), docType: 'cv', originalName: 'cv.pdf' }, { size: html.length })
    expect(made.status).toBe(201)
    await clean(keyFor(link))
    expect((await row(made.json.doc.id)).scan_status).toBe('rejected')
    expect((await open(s, link.filename)).status).toBe(403)
    expect(objects.has(keyFor(link))).toBe(false)
  })

  it('the create takes only a file sent through our link, for its own receipt', async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const application = await s.start()
    // A file sent through the server, and a body with an address for the server to fetch.
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(PDF)], { type: 'application/pdf' }), 'a.pdf')
    form.append('_payload', JSON.stringify({ application, docType: 'cv' }))
    expect((await raw(s, 'POST', '/student-documents', form)).status).toBe(400)
    const named = new FormData() // with a name as the link would give
    named.append('file', new Blob([new Uint8Array(PDF)], { type: 'application/pdf' }), randomName())
    named.append('_payload', JSON.stringify({ application, docType: 'cv' }))
    const stored = objects.size
    expect((await raw(s, 'POST', '/student-documents', named)).status).toBe(400)
    expect(objects.size).toBe(stored) // the server sent nothing to the storage
    const json = { 'content-type': 'application/json' }
    expect((await raw(s, 'POST', '/student-documents', JSON.stringify({ application, docType: 'cv', url: 'http://169.254.169.254/latest' }), json)).status).toBe(400)
    expect((await raw(s, 'POST', '/student-documents', JSON.stringify({ application, docType: 'cv', filename: 'x.pdf', mimeType: 'application/pdf', filesize: 10 }), json)).status).toBe(400)
    // Another student's receipt, or this one's receipt for another name.
    const theirs = (await askLink(other)).json
    expect((await record(s, theirs, { application, docType: 'cv' })).status).not.toBe(201)
    const mine = (await askLink(s)).json
    expect((await record(s, mine, { application, docType: 'cv' }, { filename: randomName() })).status).not.toBe(201)
    expect((await record(s, mine, { application, docType: 'cv' }, { clientUploadContext: { forged: true } })).status).not.toBe(201)
    expect((await record(s, mine, { application, docType: 'cv' }, { size: MAX_BYTES + 1 })).status).toBe(413)
    expect((await record(s, mine, { application, docType: 'cv' }, { mimeType: 'text/html' })).status).toBe(400)
    expect(await q('SELECT 1 FROM student_documents WHERE student_id = $1', [s.id])).toEqual([])
  })

  it('a create never reads the storage: not for a type Payload would inspect, not for a replayed receipt', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    const link = (await askLink(s)).json
    await put(link)
    seen.length = 0
    for (const mimeType of ['image/png', 'image/gif', 'image/svg+xml']) expect((await record(s, link, { application, docType: 'cv' }, { mimeType })).status, mimeType).toBe(400)
    expect(seen, 'no storage call while the create was read').toEqual([])
    const made = await record(s, link, { application, docType: 'cv' })
    expect(made.status).toBe(201)
    await clean(keyFor(link))
    seen.length = 0
    expect((await record(s, link, { application, docType: 'cv' })).status).not.toBe(201) // the same receipt again
    expect((await record(s, link, { application, docType: 'cv' }, { mimeType: 'image/png' })).status).not.toBe(201)
    expect(seen.filter((r) => !r.endsWith('?tagging'))).toEqual([])
  })

  it('values the student may not choose are set by the server, and the name is cleaned', async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const link = (await askLink(s)).json
    await put(link)
    const made = await record(s, link, {
      application: await s.start(),
      docType: 'cv',
      originalName: 'cv\u202Efdp.exe\u0000\u0007<script>.pdf',
      scanStatus: 'clean',
      scannedAt: '2026-01-01T00:00:00.000Z',
      student: other.id,
      uploadedByUser: adviser.id,
      uploadedByAccount: other.id,
      thumbnailURL: 'http://beacon.test.invalid/t.png', // Payload's admin would load it in staff browsers
      url: 'http://beacon.test.invalid/u.pdf',
      width: 1,
      height: 1,
    })
    expect(made.status).toBe(201)
    expect(await row(made.json.doc.id)).toMatchObject({ scan_status: 'pending', scanned_at: null, student_id: s.id, uploaded_by_user_id: null, uploaded_by_account_id: s.id, original_name: 'cvfdp.exe<script>.pdf', thumbnail_u_r_l: null, url: `/api/student-documents/file/${link.filename}`, width: null, height: null })
    // Every other column of the row is one the server sets (the type, size and name from the signed receipt).
    const columns = Object.keys(await row(made.json.doc.id)).sort()
    expect(columns).toEqual(['_objectkey', 'application_id', 'created_at', 'doc_type', 'filename', 'filesize', 'height', 'id', 'mime_type', 'original_name', 'prefix', 'scan_status', 'scanned_at', 'student_id', 'thumbnail_u_r_l', 'updated_at', 'uploaded_by_account_id', 'uploaded_by_user_id', 'url', 'width'])
    const application = await s.start()
    const long = (await askLink(s)).json
    await put(long)
    const named = await record(s, long, { application, docType: 'cv', originalName: 'x'.repeat(500) })
    expect([named.status, named.json.doc ? (await row(named.json.doc.id)).original_name.length : 0]).toEqual([201, 200])
    for (const docType of ['payslip', '', null]) {
      const l = (await askLink(s)).json
      expect((await record(s, l, { application, docType })).status, String(docType)).toBe(400)
    }
  })
})

describe('the rules of an application', () => {
  it('ten files at most for each application, failed ones included', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    for (let n = 0; n < MAX_FILES; n++) await upload(s, application)
    const link = (await askLink(s)).json
    await put(link)
    expect((await record(s, link, { application, docType: 'cv' })).status).toBe(409)
    expect((await record(adviser, (await askLink(adviser, { filename: 'Proof.pdf' })).json, { application, docType: 'cv' })).status).toBe(409)
    expect(await q('SELECT count(*)::int AS n FROM student_documents WHERE application_id = $1', [application])).toEqual([{ n: MAX_FILES }])
  })

  it('ten at most also when the last ones come at the same moment', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    for (let n = 0; n < MAX_FILES - 1; n++) await upload(s, application)
    const links = []
    for (let n = 0; n < 4; n++) {
      const link = (await askLink(s)).json
      await put(link)
      links.push(link)
    }
    const statuses = (await Promise.all(links.map((link) => record(s, link, { application, docType: 'cv' })))).map((r) => r.status).sort()
    expect(statuses).toEqual([201, 409, 409, 409])
    expect(await q('SELECT count(*)::int AS n FROM student_documents WHERE application_id = $1', [application])).toEqual([{ n: MAX_FILES }])
  })

  it("another student's application is not found; an application of a deleted account takes nothing", async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const theirs = await other.start()
    for (const application of [theirs, crypto.randomUUID(), 'not-an-id', null]) {
      const link = (await askLink(s)).json
      expect((await record(s, link, { application, docType: 'cv' })).status, String(application)).toBe(404)
    }
    const sent = await other.sent()
    await q('UPDATE applications SET student_id = NULL WHERE id = $1', [sent])
    const link = (await askLink(adviser, { filename: 'Proof.pdf' })).json
    expect((await record(adviser, link, { application: sent, docType: 'enrolment_proof' })).status).toBe(409)
  })

  it('enrolment proof once sent; on a closed application only staff add it, and nothing else', async () => {
    const s = await applicant(payload)
    const draft = await s.start()
    const sent = await s.sent()
    const closed = await s.sent()
    await q(`UPDATE applications SET status = 'enrolled', closed_at = now(), outcome = 'enrolled' WHERE id = $1`, [closed])
    const by = async (who: Who, application: string, docType: string) => {
      const link = (await askLink(who, who === s ? {} : { filename: 'Proof.pdf' })).json
      await put(link)
      return (await record(who, link, { application, docType })).status
    }
    expect(await by(s, draft, 'enrolment_proof')).toBe(409)
    expect(await by(adviser, draft, 'enrolment_proof')).toBe(409)
    expect(await by(s, sent, 'enrolment_proof')).toBe(201) // the owner allowed students too (M8 brief)
    expect(await by(s, sent, 'cv')).toBe(201) // documents still needed after sending
    expect(await by(s, closed, 'enrolment_proof')).toBe(409)
    expect(await by(s, closed, 'cv')).toBe(409)
    expect(await by(adviser, closed, 'cv')).toBe(409)
    expect(await by(adviser, closed, 'enrolment_proof')).toBe(201)
  })
})
