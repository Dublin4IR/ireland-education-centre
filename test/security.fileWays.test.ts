import config from '@payload-config'
import { handleEndpoints, type Endpoint, type Payload } from 'payload'
import { wordBoundariesRegex } from 'payload/shared'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { checkScans } from '../src/documents/jobs'
import { MAX_FILES } from '../src/documents/limits'
import { waiting } from './accounts.helpers'
import { applicant, offering, staffBrowser } from './applications.helpers'
import { askLink, put, raw, record, removeDoc, scan, upload, type Who } from './documents.helpers'
import { seen } from './fakeS3'
import { payloadInstance } from './helpers'

// Round 4a, part D: what a browser gets where a file cannot be opened, the page asking again, the count before the upload,
// and the name of an application on the staff screens. Each from every role, with hostile input.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let admin: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  adviser = await staffBrowser(payload, 'adviser')
  admin = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const clean = async (key: string) => {
  scan(key)
  await checkScans(payload)
}

const PAGE = { accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8', 'sec-fetch-mode': 'navigate' }
const visit = (who: Who, filename: string, headers: Record<string, string> = PAGE, query = '') => raw(who, 'GET', `/student-documents/file/${encodeURIComponent(filename)}${query}`, undefined, headers)
const MINE = '/account/documents?done=file-not-open'
const SIGN_IN = '/account/sign-in?next=%2Faccount%2Fdocuments'
const STAFF = '/admin/collections/student-documents'

describe('opening a file by hand never ends on computer text', () => {
  it('every role: the file, the own list with one sentence, or the sign-in page; callers of the API get what they got', async () => {
    const [s, other, company] = [await applicant(payload), await applicant(payload), await applicant(payload, { kind: 'company' })]
    const application = await s.start()
    const [good, pending, infected] = [await upload(s, application), await upload(s, application), await upload(s, application)]
    scan(infected.key, 'THREATS_FOUND')
    await clean(good.key)
    const gone = `${crypto.randomUUID()}.pdf`
    const halfway = await staffBrowser(payload, 'adviser')
    halfway.jar.clear()
    await halfway.login(halfway.email)
    const editor = await staffBrowser(payload, 'editor')
    const file = expect.stringContaining('/student-docs/')

    const cases: [string, Who, string, unknown][] = [
      ['owner, clean', s, good.filename, file],
      ['owner, pending', s, pending.filename, MINE],
      ['owner, infected', s, infected.filename, MINE],
      ['owner, not there', s, gone, MINE],
      ['another student', other, good.filename, MINE],
      ['another student, not there', other, gone, MINE],
      ['company', company, good.filename, MINE],
      ['nobody', null, good.filename, SIGN_IN],
      ['nobody, not there', null, gone, SIGN_IN],
      ['adviser, clean', adviser, good.filename, file],
      ['admin, clean', admin, good.filename, file],
      ['adviser, pending', adviser, pending.filename, `${STAFF}?file=not-open`],
      ['adviser, not there', adviser, gone, `${STAFF}?file=not-open`],
      ['adviser without 2-step', halfway, good.filename, `${STAFF}?file=not-open`],
      ['editor', editor, good.filename, `${STAFF}?file=not-open`],
    ]
    for (const [who, as, name, to] of cases) {
      expect(await visit(as, name), who).toEqual({ status: 302, json: null, location: to })
      const asked = await visit(as, name, { accept: 'application/json' })
      expect(asked.status, who).toBe(to === file ? 302 : 403)
      if (to !== file) expect(asked.json, who).toHaveProperty('errors')
    }
    // Payload's own link, which only staff screens show: back to the staff side.
    expect((await visit(null, good.filename, PAGE, '?prefix=docs')).location).toBe(STAFF)
    // "Open" on the privacy screen: the same, also for a file that is not there, and it opens nothing more to anybody.
    for (const name of [good.filename, gone]) expect((await visit(null, name, PAGE, '?staff=1')).location).toBe(STAFF)
    expect((await visit(other, good.filename, PAGE, '?staff=1')).location).toBe(MINE)
    expect((await visit(editor, good.filename, PAGE, '?staff=1')).location).toBe(`${STAFF}?file=not-open`)
    // An older browser sends no Sec-Fetch-Mode; a script of a page does, and is no visit.
    expect((await visit(s, gone, { accept: 'text/html' })).location).toBe(MINE)
    expect((await visit(s, gone, { ...PAGE, 'sec-fetch-mode': 'cors' })).status).toBe(403)
    // Logged exactly when it was handed out: owner, adviser and admin, by hand and through the API.
    expect(await q(`SELECT count(*)::int AS n FROM document_access_log WHERE action = 'view' AND document_id = $1`, [good.id])).toEqual([{ n: 6 }])
    expect(await q(`SELECT 1 FROM document_access_log WHERE action = 'view' AND document_id = ANY($1)`, [[pending.id, infected.id]])).toEqual([])
  })

  it('hostile names, headers and addresses never lead to another site and say nothing else', async () => {
    const s = await applicant(payload)
    for (const name of ['//evil.test', '../../etc/passwd', '..\\x', 'a\r\nLocation: https://evil.test', '<script>.pdf', "' OR 1=1", 'x'.repeat(5000), '%00']) {
      expect((await visit(s, name)).location, name).toBe(MINE)
      expect((await visit(null, name)).location, name).toBe(SIGN_IN)
    }
    for (const query of ['?next=https://evil.test', '?prefix=https://evil.test', '?done=x&file=y']) expect([MINE], query).toContain((await visit(s, 'x.pdf', PAGE, query)).location)
    for (const accept of ['', '*/*', 'text/htm', 'x'.repeat(5000), 'application/json, text/plain']) expect((await visit(s, 'x.pdf', { accept })).status, accept.slice(0, 20)).toBe(403)
  })

  it('a fault of our own leads there too, and is reported', async () => {
    const s = await applicant(payload)
    const log = vi.spyOn(payload.logger, 'error').mockImplementation(() => undefined)
    const { answerBrowsers } = await import('../src/collections/StudentDocuments') // not at the top: test/http.ts comes first
    const route: Endpoint = { path: '/file/:filename', method: 'get', handler: async () => { throw new Error('broken') } }
    answerBrowsers({ endpoints: [route] })
    const res = (await route.handler({ headers: new Headers(PAGE), user: { id: s.id, collection: 'accounts', kind: 'student' }, payload, searchParams: new URLSearchParams() } as never)) as Response
    expect([res.status, res.headers.get('location')]).toEqual([302, MINE])
    expect(log).toHaveBeenCalledTimes(1)
    log.mockRestore()
  })

  it('staff get no address for a file that is not clean', async () => {
    const s = await applicant(payload)
    const application = await s.start()
    const [good, pending] = [await upload(s, application), await upload(s, application)]
    await clean(good.key)
    await q(`UPDATE student_documents SET scan_status = 'pending' WHERE id = $1`, [pending.id])
    expect((await raw(adviser, 'GET', `/student-documents/${good.id}`)).json.url).toContain(good.filename)
    expect((await raw(adviser, 'GET', `/student-documents/${pending.id}`)).json.url).toBeNull()
  })
})

describe('asking which files still wait', () => {
  it('a student gets the ids of their own waiting files, nobody else gets anything, and it leaves no trace', async () => {
    const [s, other, company] = [await applicant(payload), await applicant(payload), await applicant(payload, { kind: 'company' })]
    const application = await s.start()
    const [good, pending] = [await upload(s, application), await upload(s, application)]
    await clean(good.key)
    await q(`UPDATE student_documents SET scan_status = 'pending' WHERE id = $1`, [pending.id])
    const before = await q(`SELECT (SELECT count(*) FROM document_access_log) AS log, (SELECT count(*) FROM form_rate) AS rate, (SELECT row_to_json(a) FROM accounts a WHERE id = $1) AS account`, [s.id])
    const ask = (who: Who, headers: Record<string, string> = {}) => raw(who, 'GET', '/student-documents/waiting', undefined, headers)
    expect(await ask(s)).toMatchObject({ status: 200, json: { waiting: [pending.id] } })
    expect((await ask(other)).json).toEqual({ waiting: [] })
    expect((await ask(null)).status).toBe(401)
    expect((await ask(company)).status).toBe(403)
    for (const who of [adviser, admin]) expect((await ask(who)).status).toBe(401)
    expect((await ask(s, { 'x-iec-student': other.id })).status).toBe(403) // the page was made for somebody else
    expect(await q(`SELECT (SELECT count(*) FROM document_access_log) AS log, (SELECT count(*) FROM form_rate) AS rate, (SELECT row_to_json(a) FROM accounts a WHERE id = $1) AS account`, [s.id])).toEqual(before)
  })
})

describe('the 11th file is refused before it is sent', () => {
  const full = async (s: Awaited<ReturnType<typeof applicant>>, application: string) =>
    q(
      `INSERT INTO student_documents (application_id, student_id, doc_type, scan_status, filename, prefix, _objectkey, mime_type, filesize, original_name)
       SELECT $1, $2, 'cv', 'clean', gen_random_uuid() || '.pdf', 'docs', gen_random_uuid(), 'application/pdf', 10, 'full.pdf' FROM generate_series(1, $3)`,
      [application, s.id, MAX_FILES],
    )
  const words = (a: { json: { errors: { message: string }[] } }) => a.json.errors[0].message

  it('unsent: delete one first; sent: write to your adviser; the last step says the same; an old page without the application goes on', async () => {
    const s = await applicant(payload)
    const [draft, sent] = [await s.start(), await s.sent()]
    expect((await askLink(s, { application: sent, docType: 'cv' })).status).toBe(200)
    for (const [application, say] of [[draft, /Delete one first/], [sent, /Write to your adviser/]] as const) {
      await full(s, application)
      seen.length = 0
      const first = await askLink(s, { application, docType: 'cv' })
      expect(first.status).toBe(409)
      expect(words(first)).toMatch(say)
      expect(first.json).not.toHaveProperty('url')
      expect(seen).toEqual([])
      const old = await askLink(s)
      expect(old.status).toBe(200)
      await put(old.json)
      const last = await record(s, old.json, { application, docType: 'cv' })
      expect([last.status, words(last)]).toEqual([409, words(first)])
    }
  })

  it('one of the ten failed the virus check: a sent application says to delete that one, in both places, and then there is room', async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const [draft, sent] = [await s.start(), await s.sent()]
    for (const state of ['infected', 'rejected']) {
      for (const [application, say] of [[draft, /most\. Delete one first\.$/], [sent, /most\. Delete the file that did not pass the virus check first\.$/]] as const) {
        await q('DELETE FROM student_documents WHERE application_id = $1', [application])
        await full(s, application)
        const [{ id }] = await q('UPDATE student_documents SET scan_status = $2 WHERE id = (SELECT id FROM student_documents WHERE application_id = $1 LIMIT 1) RETURNING id', [application, state])
        const first = await askLink(s, { application, docType: 'cv' })
        expect([first.status, words(first)]).toEqual([409, expect.stringMatching(say)])
        const old = await askLink(s)
        await put(old.json)
        const last = await record(s, old.json, { application, docType: 'cv' })
        expect([last.status, words(last)]).toEqual([409, words(first)])
        expect(words(await askLink(adviser, { application, docType: 'cv' }))).toMatch(/Delete one first/)
        expect((await askLink(other, { application, docType: 'cv' })).status).toBe(404) // and learns nothing of the failed file
        expect((await removeDoc(s, id)).status).toBe(200) // what the words promise
        expect((await askLink(s, { application, docType: 'cv' })).status).toBe(200)
      }
    }
  })

  it("somebody else's application, full or not, one that does not exist and nonsense all get one answer", async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const [theirs, theirFull] = [await other.start(), await other.start()]
    await full(other, theirFull)
    const answers = []
    for (const application of [theirs, theirFull, crypto.randomUUID(), 'nonsense', '', 7, null, { equals: theirs }, [theirs], "' OR 1=1 --"]) answers.push(await askLink(s, { application, docType: 'cv' }))
    expect(new Set(answers.map((a) => JSON.stringify([a.status, a.json])))).toEqual(new Set([JSON.stringify([404, { errors: [{ message: 'Application not found.' }] }])]))
    const company = await applicant(payload, { kind: 'company' })
    expect((await askLink(company, { application: theirs, docType: 'cv' })).status).toBe(403)
    expect((await askLink(null, { application: theirs, docType: 'cv' })).status).toBe(401)
    expect((await askLink(adviser, { application: theirs, docType: 'cv' })).status).toBe(200)
  })
})

describe('the name of an application for staff', () => {
  // Past the check against openapi.json, which describes whole rows as a student gets them.
  const get = async (who: Awaited<ReturnType<typeof staffBrowser>> | { cookie: string }, path: string) => {
    const ask = (headers: Headers) => handleEndpoints({ config, request: new Request(`http://localhost:3000/api${path}`, { headers }) })
    const res = 'visit' in who ? await who.visit(() => ask(who.headers())) : await ask(new Headers({ origin: 'http://localhost:3000', cookie: who.cookie }))
    return { status: res.status, body: (await res.json()) as { label?: string; docs: { label: string }[] } }
  }
  const pick = (who: Parameters<typeof get>[0], where: string) => get(who, `/applications?depth=0&limit=10&select[label]=true&${where}`)
  const like = (word: string) => `where[and][0][label][like]=${encodeURIComponent(word)}`

  it('student, course, college and intake, closed when it is; follows the name; found by any of them; stays after the account is gone', async () => {
    const name = `Nora ${crypto.randomUUID().slice(0, 8)}`
    const s = await applicant(payload, { name })
    const [one, two] = [await s.sent(await offering(payload, { intakeMonth: 9, intakeYear: 2062 })), await s.sent(await offering(payload, { intakeMonth: 1, intakeYear: 2063 }))]
    const [{ course_title: course, partner_name: college }] = await q('SELECT course_title, partner_name FROM applications WHERE id = $1', [one])
    const labels = async (word: string) => (await pick(adviser, like(word))).body.docs.map((d) => d.label).sort()
    const full = [`${name}, ${course}, ${college}, January 2063`, `${name}, ${course}, ${college}, September 2062`]
    expect(await labels(name)).toEqual(full)
    expect(await labels(`${name} ${String(course).toLowerCase()}`)).toEqual(full)
    expect(await labels(`${course}, ${college} ${name}`)).toEqual(full)
    expect(await labels(full[1])).toEqual([full[1]]) // what the box shows, typed as it is
    for (const month of ['September', 'september 2062', 'Sept', 'Sep', '2062 September']) {
      expect(await labels(`${name} ${month}`), month).toEqual([full[1]])
      expect(wordBoundariesRegex(`${name} ${month}`).test(full[1]), month).toBe(true) // the box itself sifts the answers once more
    }
    for (const month of ['September 2063', 'Septembers', 'October']) expect(await labels(`${name} ${month}`), month).toEqual([])
    expect(await labels(`${name} no-such-course`)).toEqual([])
    await adviser.change(two, { status: 'withdrawn' })
    expect((await get(adviser, `/applications/${two}`)).body.label).toBe(`${full[0]}, closed`)
    await q('UPDATE accounts SET name = $2 WHERE id = $1', [s.id, `${name} New`])
    expect(await labels(name)).toEqual([`${name} New, ${course}, ${college}, January 2063, closed`, `${name} New, ${course}, ${college}, September 2062`])
    await q('UPDATE applications SET student_id = NULL WHERE id = $1', [two])
    expect((await get(adviser, `/applications/${two}`)).body.label).toBe(`${name} New, ${course}, ${college}, January 2063, closed`)
  })

  it('no student sees the field or can ask by it, and nobody can write it', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    for (const path of [`/applications/${id}`, '/applications', `/applications/${id}?select[label]=true`, '/applications?select[label]=true']) {
      const { status, body } = await get(s, path)
      expect(status, path).toBe(200)
      expect(JSON.stringify(body), path).not.toContain('"label"')
    }
    // Asking by it is asking by their own name, on their own rows, as before.
    const other = await applicant(payload, { name: 'Somebody Else' })
    await other.sent()
    for (const word of ['Somebody', 'MSc', '2028']) expect((await get(s, `/applications?where[label][like]=${word}`)).body.docs, word).toEqual([])
    for (const role of ['editor', 'sales', 'builder'] as const) expect((await pick(await staffBrowser(payload, role), like('a'))).status, role).toBe(403)
    const res = await adviser.change(id, { label: 'FORGED' })
    expect(JSON.stringify(res.body)).not.toContain('FORGED')
  })

  it('is a column of the list, but no filter: Payload would make that one of the student name alone', () => {
    const field = payload.collections.applications.config.fields.find((f) => 'name' in f && f.name === 'label')
    expect(field?.admin).toMatchObject({ disableListFilter: true })
    expect(field?.admin).not.toHaveProperty('disableListColumn')
  })

  it('odd things typed in the box are never a server error', async () => {
    for (const word of ["' OR 1=1 --", '\\', '%_%', ',', ' ', '99999999999999', '0000', 'x'.repeat(200), Array(100).fill('a').join(' ')]) expect((await pick(adviser, like(word))).status, word.slice(0, 20)).toBe(200)
  })
})
