import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { ANSWERS, applicant, offering, staffBrowser, whileHeld } from './applications.helpers'
import { PASSWORD, api, fakeMail, graphql, settle, waiting } from './accounts.helpers'
import { publish } from './facts.helpers'
import { payloadInstance } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let admin: typeof adviser
let other: typeof adviser // a second Adviser
beforeAll(async () => {
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  adviser = await staffBrowser(payload, 'adviser')
  admin = await staffBrowser(payload, 'admin')
  other = await staffBrowser(payload, 'adviser')
})
afterAll(() => payload.destroy())
beforeEach(() => void (waiting.length = 0))
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const stored = async (id: string) => (await q('SELECT * FROM applications WHERE id = $1', [id]))[0]
const WRITES = (id: string) => [['answers', { answers: ANSWERS }], ['send', {}], ['delete', {}]].map(([path, body]) => [`/applications/${id}/${path}`, body] as const)

describe('who may do what', () => {
  it('students and Advisers and Admins read, Advisers and Admins change the status, and nobody creates or deletes directly', async () => {
    const [s, other, company] = [await applicant(payload), await applicant(payload), await applicant(payload, { kind: 'company' })]
    const id = await s.sent()
    const editor = await staffBrowser(payload, 'editor')
    const sales = await staffBrowser(payload, 'sales')
    const builder = await staffBrowser(payload, 'builder')
    const [{ id: event }] = await q('SELECT id FROM application_events WHERE application_id = $1', [id])
    const account = (cookie?: string) => (method: string, path: string, body?: unknown) => api(method, path, body, { cookie }).then((r) => ({ status: r.status, body: r.json }))
    const staffMember = (b: typeof adviser) => (method: string, path: string, body?: unknown) => b.send(method, path, body)
    // [read one, list, change, create, delete one], then the same for events where change means editing one.
    const ALL = [200, 200, 200, 403, 403]
    const NONE = [403, 403, 403, 403, 403]
    const cases: [string, ReturnType<typeof account>, number[], number[]][] = [
      ['anonymous', account(), NONE, NONE],
      ['owner', account(s.cookie), [200, 200, 403, 403, 403], [200, 200, 403, 403, 403]],
      ['other student', account(other.cookie), [404, 200, 403, 403, 403], [404, 200, 403, 403, 403]],
      ['company', account(company.cookie), NONE, NONE],
      ['adviser', staffMember(adviser), ALL, [200, 200, 403, 403, 403]],
      ['admin', staffMember(admin), ALL, [200, 200, 403, 403, 403]],
      ['editor', staffMember(editor), NONE, NONE],
      ['sales', staffMember(sales), NONE, NONE],
      ['builder', staffMember(builder), NONE, NONE],
    ]
    for (const [who, send, applications, events] of cases) {
      for (const [slug, row, want] of [['applications', id, applications], ['application-events', event, events]] as const) {
        const got = [
          await send('GET', `/${slug}/${row}`),
          await send('GET', `/${slug}`),
          await send('PATCH', `/${slug}/${row}`, {}),
          await send('POST', `/${slug}`, {}),
          await send('DELETE', `/${slug}/${row}`),
        ]
        expect(got.map((g) => g.status), `${who} on ${slug}`).toEqual(want)
        if (who === 'other student') expect(got[1].body.docs).toEqual([])
      }
      if (who !== 'owner' && who !== 'other student') {
        for (const [path, body] of WRITES(id)) expect([401, 403], `${who} ${path}`).toContain((await send('POST', path, body)).status)
        for (const [method, path] of [['POST', '/applications/start'], ['GET', '/applications/statuses']]) expect([401, 403], `${who} ${path}`).toContain((await send(method, path, method === 'POST' ? {} : undefined)).status)
      }
    }
    expect(await stored(id)).toMatchObject({ status: 'sent_to_iec' })
  })

  it('staff who passed only the password see nothing', async () => {
    const b = await staffBrowser(payload, 'adviser')
    b.jar.clear()
    expect((await b.login(b.email)).status).toBe(200)
    for (const path of ['/applications', '/application-events']) expect((await b.send('GET', path)).status).toBe(403)
    const id = await (await applicant(payload)).sent()
    expect((await b.change(id, { status: 'offer' })).status).toBe(403)
  })

  it('a switched-off Adviser sees nothing at once', async () => {
    const b = await staffBrowser(payload, 'adviser')
    await admin.send('PATCH', `/users/${b.id}`, { deactivatedAt: new Date().toISOString() })
    expect((await b.send('GET', '/applications')).status).toBe(403)
  })
})

describe('a student', () => {
  it('gets the same answer for someone else\'s application as for one that does not exist, and changes nothing', async () => {
    const [s, victim] = [await applicant(payload), await applicant(payload)]
    for (const id of [await victim.start(), await victim.sent()]) {
      const before = await stored(id)
      for (const [path, body] of WRITES(id)) {
        const [theirs, nobodys] = [await s.post(path, body), await s.post(path.replace(id, crypto.randomUUID()), body)]
        expect([theirs.status, theirs.text], path).toEqual([404, nobodys.text])
      }
      expect(await stored(id)).toEqual(before)
      expect((await s.get(`/applications?where[id][equals]=${id}`)).json.docs).toEqual([])
      expect((await s.get(`/application-events?where[application][equals]=${id}`)).json.docs).toEqual([])
    }
    for (const id of ["1' OR '1'='1", '1', '%00', s.id]) expect((await s.post(`/applications/${encodeURIComponent(id)}/send`, {})).status, id).toBe(404)
  })

  it('cannot set any system field, through any route', async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const system = {
      student: other.id, student_id: other.id, studentName: 'X', studentEmail: 'x@test.invalid', partnerName: 'X', courseTitle: 'X', campusName: 'X', intakeMonth: 1, intakeYear: 2030,
      status: 'offer', statusNote: 'X', submittedAt: '2026-01-01T00:00:00.000Z', closedAt: '2026-01-01T00:00:00.000Z', outcome: 'offer',
      papersDeletedAt: '2026-01-01T00:00:00.000Z', createdAt: '2001-01-01T00:00:00.000Z', id: crypto.randomUUID(), history: { docs: [] },
    }
    const intake = await offering(payload)
    const res = await s.post('/applications/start', { offering: intake, ...system })
    const id = res.json.id
    const before = await stored(id)
    expect(before).toMatchObject({ student_id: s.id, offering_id: intake, status: 'started', submitted_at: null, closed_at: null, outcome: null, papers_deleted_at: null, course_title: 'MSc Data', student_email: s.email })
    expect(id).not.toBe(system.id)
    expect(before.created_at.getFullYear()).toBeGreaterThan(2025)

    expect((await s.post(`/applications/${id}/answers`, { answers: {}, offering: await offering(payload), ...system })).status).toBe(200)
    expect((await s.answer(id, system)).status).toBe(400)
    for (const method of ['PATCH', 'PUT', 'DELETE']) expect([403, 404, 501], method).toContain((await api(method, `/applications/${id}`, system, { cookie: s.cookie })).status)
    expect((await api('PATCH', `/applications?where[id][equals]=${id}`, system, { cookie: s.cookie })).status).toBe(403)
    const { errors } = await graphql(`mutation { updateApplication(id: "${id}", data: { status: "offer" }) { id } }`, { cookie: s.cookie })
    expect(errors?.length).toBeGreaterThan(0)
    expect(await stored(id)).toEqual({ ...before, answers: expect.toBeOneOf([null, {}]), updated_at: expect.any(Date) })
    await s.answer(id)
    // Whatever `answers` means to the sending, it writes none.
    expect((await s.post(`/applications/${id}/send`, { answers: { note: 'X' }, ...system })).status).toBeLessThan(500)
    expect((await stored(id)).answers).toEqual(ANSWERS)
    if (!(await stored(id)).submitted_at) expect((await s.post(`/applications/${id}/send`, system)).status).toBe(200)
    expect(await stored(id)).toMatchObject({ status: 'sent_to_iec', answers: ANSWERS, outcome: null, closed_at: null, student_id: s.id })
  })

  it('does not see the note or which staff member made a change', async () => {
    const s = await applicant(payload)
    await q(`UPDATE users SET name = 'Colleague Name' WHERE id = $1`, [adviser.id])
    const id = await s.sent()
    await adviser.change(id, { status: 'documents_needed', statusNote: 'Internal words' })
    for (const path of [`/applications/${id}?depth=2`, '/applications?depth=2', '/application-events?depth=2', '/applications?joins[history][limit]=1', `/application-events?where[application][equals]=${id}&select[byName]=true&select[toStatus]=true`]) {
      const { text, status } = await s.get(path)
      expect(status, path).toBe(200)
      expect(text, path).toContain('documents_needed')
      for (const secret of ['Internal words', 'Colleague', 'byName', 'loadedStatus', adviser.id, adviser.email]) expect(text, path).not.toContain(secret)
    }
    // Staff see who it was by name, and nothing else of that person.
    for (const b of [other, admin]) {
      const { body } = await b.send('GET', `/applications/${id}`)
      expect(body.history.docs[0]).toMatchObject({ note: 'Internal words', byName: 'Colleague Name' })
      expect(body.history.docs[1].byName).toBeNull() // the student
    }
    expect((await other.send('GET', `/application-events?where[application][equals]=${id}&select[byName]=true`)).body.docs[0].byName).toBe('Colleague Name')
    expect(JSON.stringify((await other.send('GET', `/applications/${id}?depth=5`)).body)).not.toContain(adviser.email)
    expect((await other.send('GET', `/users/${adviser.id}`)).status).toBe(404)
    for (const format of ['json', 'pdf']) {
      const { text, bytes } = await s.post('/accounts/export', { format, currentPassword: PASSWORD })
      for (const secret of ['Colleague', 'loadedStatus']) expect(`${text}${bytes}`, format).not.toContain(secret)
    }
  })

  it('cannot ask through the history for what a filter may not ask', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    const deep = 'application.offering.course.partner.agreementNote'
    const history = [
      `where[${deep}][like]=x`, `where[or][0][and][0][${deep.replaceAll('.', '__')}][like]=x`, `sort=-${deep}`, `sort=id,${deep}`, `sort[0]=id&joins[history][sort][1]=${deep}`, `sort[a]=${deep}`,
    ].map((x) => `joins[history][${x.replace(/^(where|sort)/, '$1]')}`)
    for (const path of ['/applications', `/applications/${id}`]) {
      for (const x of history) {
        const { status, text } = await s.get(`${path}?${x}`)
        expect([status, text], x).toEqual([400, expect.stringContaining('Filters can follow one link at most.')])
      }
    }
    // Payload's own refusal of a field that is hidden or not stored, with another shape of `data`.
    for (const field of ['byName', 'byUser', 'note']) {
      for (const x of [`sort=${field}`, `where[${field}][exists]=true`]) {
        for (const path of ['/applications', `/applications/${id}`]) {
          const { status, json } = await s.get(`${path}?joins[history][${x.replace(/^(where|sort)/, '$1]')}`)
          expect([status, json.errors[0].data], x).toEqual([400, expect.arrayContaining([{ path: field }])])
        }
      }
    }
    for (const args of [`sort: "${deep}"`, `where: { application__offering__course: { exists: true } }`]) {
      expect((await graphql(`{ Applications { docs { history(${args}) { docs { id } } } } }`, { cookie: s.cookie })).errors?.length, args).toBeGreaterThan(0)
    }
    expect((await s.get('/applications?joins[history][where][toStatus][equals]=sent_to_iec&joins[history][sort]=createdAt')).json.docs[0].history.docs).toHaveLength(1)
    expect((await adviser.send('GET', `/applications/${id}?joins[history][where][application.offering.course.title][exists]=true`)).status).toBe(200) // staff may, as with any filter
  })

  it('answers cannot change between the check and the sending', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    await s.answer(id)
    const real = payload.db.drizzle.transaction
    const spy = vi.spyOn(payload.db.drizzle, 'transaction').mockImplementation((async (...args: Parameters<typeof real>) => {
      spy.mockRestore()
      expect((await s.answer(id, { note: 'changed' })).status).toBe(200)
      return real.apply(payload.db.drizzle, args)
    }) as typeof real)
    expect((await s.post(`/applications/${id}/send`, {})).status).toBe(409)
    expect(await stored(id)).toMatchObject({ status: 'started', submitted_at: null })
  })

  it.each([['answers', { answers: { note: 'changed' } }], ['delete', {}]])('%s waits for a send that is being saved, and then changes nothing', async (path, body) => {
    const s = await applicant(payload)
    const id = await s.start()
    await s.answer(id)
    const sending = `UPDATE applications SET status = 'sent_to_iec', submitted_at = now() WHERE id = $1`
    expect((await whileHeld(payload, [sending, id], () => s.post(`/applications/${id}/${path}`, body))).status).toBe(409)
    expect(await stored(id)).toMatchObject({ status: 'sent_to_iec', answers: ANSWERS })
    expect(await q('SELECT count(*)::int AS n FROM application_events WHERE application_id = $1', [id])).toEqual([{ n: 1 }])
  })

  it('a send locks the account before the application, so a delete of the account cannot lock both up', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    await s.answer(id)
    const sent = await whileHeld(payload, ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', s.id], () => s.post(`/applications/${id}/send`, {}), [['SELECT 1 FROM applications WHERE id = $1 FOR UPDATE NOWAIT', id]])
    expect(sent.status).toBe(200)
  })

  it('sending twice at once sends once, and deleting at the same moment never leaves half of one', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    await s.answer(id)
    const answers = await Promise.all([...Array(4).fill('send'), 'delete'].map((path) => s.post(`/applications/${id}/${path}`, {})))
    expect(answers.filter((a) => a.status === 200)).toHaveLength(1)
    for (const a of answers) expect([200, 404, 409]).toContain(a.status)
    const row = await stored(id)
    expect(await q('SELECT count(*)::int AS n FROM application_events WHERE application_id = $1', [id])).toEqual([{ n: row ? 2 : 0 }])
  })
})

describe('staff', () => {
  it('can change the status and nothing else', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    const { answers, student_id, closed_at, created_at, submitted_at, course_title, student_name, offering_id } = await stored(id)
    const all = { student: adviser.id, offering: null, studentName: 'X', studentEmail: 'x@test.invalid', partnerName: 'X', courseTitle: 'X', campusName: 'X', intakeMonth: 1, intakeYear: 2030, answers: { note: 'X' }, submittedAt: null, closedAt: '2026-01-01T00:00:00.000Z', outcome: 'offer', papersDeletedAt: '2026-01-01T00:00:00.000Z', createdAt: '2001-01-01T00:00:00.000Z' }
    expect((await admin.change(id, { status: 'documents_needed', ...all })).status).toBe(200)
    expect(await stored(id)).toMatchObject({ status: 'documents_needed', answers, student_id, closed_at, created_at, submitted_at, course_title, student_name, offering_id, outcome: null, papers_deleted_at: null })
  })

  it('only an Admin with 2-step opens a closed application again', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    await adviser.change(id, { status: 'refused' })
    const before = await stored(id)
    const half = await staffBrowser(payload, 'admin')
    half.jar.clear()
    expect((await half.login(half.email)).status).toBe(200)
    const [editor, sales, builder] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'builder')]
    const open = { status: 'offer', loadedStatus: 'refused' }
    for (const [who, b, want] of [['adviser', adviser, 400], ['admin, password only', half, 403], ['editor', editor, 403], ['sales', sales, 403], ['builder', builder, 403]] as const) {
      expect((await b.change(id, open)).status, who).toBe(want)
    }
    expect((await adviser.change(id, open)).body.errors[0].data.errors[0].message).toContain('Only an Admin')
    for (const cookie of [s.cookie, (await applicant(payload, { kind: 'company' })).cookie, undefined]) {
      expect((await api('PATCH', `/applications/${id}`, open, { cookie })).status).toBe(403)
    }
    await expect(payload.update({ collection: 'applications', id, data: open, overrideAccess: true })).rejects.toThrow() // server code without a person
    expect(await stored(id)).toEqual(before)
    expect((await admin.change(id, open)).status).toBe(200)
  })

  it('cannot change many at once', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    expect((await admin.send('PATCH', `/applications?where[id][equals]=${id}`, { status: 'offer' })).status).toBe(403)
    expect(await stored(id)).toMatchObject({ status: 'sent_to_iec' })
  })
})

describe('hostile input', () => {
  it('text in answers is stored and given back as text, to the student and to staff', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    const nasty = `<script>alert(1)</script><img src=x onerror=alert(1)> '; DROP TABLE applications; -- {{7*7}} \${7*7} #read("/etc/passwd") =1+1 \u202e`
    expect((await s.answer(id, { ...ANSWERS, nationality: 'O\'Example "x" \\', note: nasty })).status).toBe(200)
    expect((await s.post(`/applications/${id}/send`, {})).status).toBe(200)
    expect((await s.read(id)).answers.note).toBe(nasty)
    expect((await adviser.send('GET', `/applications/${id}`)).body.answers.note).toBe(nasty)
    const pdf = await s.post('/accounts/export', { format: 'pdf', currentPassword: PASSWORD })
    expect(pdf.status).toBe(200)
  })

  it('odd bodies get a plain refusal, never a server error', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    for (const body of [{}, { offering: null }, { offering: ['x'] }, { offering: { equals: 'x' } }, { offering: "' OR 1=1 --" }]) expect((await s.post('/applications/start', body)).status, JSON.stringify(body)).toBe(400)
    const deep = JSON.parse('['.repeat(5000) + ']'.repeat(5000))
    for (const answers of [null, 'x', [], { nationality: '\u0000' }, { nationality: '\ud800' }, { nationality: deep }, { '\u0000': 'x' }, { note: 'x'.repeat(1_000_000) }]) {
      expect((await s.answer(id, answers)).status, String(JSON.stringify(answers)).slice(0, 60)).toBe(400)
    }
    expect((await s.post(`/applications/${id}/answers`, {})).status).toBe(400)
    expect((await stored(id)).answers).toBeNull()
  })
})

describe('delete my account', () => {
  it('closes and empties sent applications, deletes unsent ones, and leaves the short record only', async () => {
    const s = await applicant(payload, { name: 'Leaving Student' })
    const [open, closed, draft] = [await s.sent(), await s.sent(), await s.start()]
    await adviser.change(open, { status: 'offer', statusNote: 'Private words' })
    await adviser.change(closed, { status: 'refused', statusNote: 'Private words' })
    const closedBefore = await stored(closed)
    expect((await s.post('/accounts/delete', { currentPassword: PASSWORD })).status).toBe(200)
    await settle()

    const kept = { student_id: null, answers: null, student_name: 'Leaving Student', student_email: s.email, course_title: 'MSc Data' }
    expect(await stored(open)).toMatchObject({ ...kept, status: 'withdrawn', outcome: 'withdrawn', closed_at: expect.any(Date), submitted_at: expect.any(Date) })
    expect(await stored(closed)).toMatchObject({ ...kept, status: 'refused', outcome: 'refused', closed_at: closedBefore.closed_at })
    expect(await stored(draft)).toBeUndefined()
    const events = await q('SELECT application_id, from_status, to_status, by_account_id, note FROM application_events WHERE application_id = ANY($1) ORDER BY created_at', [[open, closed, draft]])
    expect(events.filter((e) => e.application_id === open).at(-1)).toMatchObject({ from_status: 'offer', to_status: 'withdrawn', note: 'account deleted' })
    expect(events).toHaveLength(7)
    expect(events.every((e) => e.by_account_id === null && (e.note === null || e.note === 'account deleted'))).toBe(true)
    expect(await q('SELECT 1 FROM application_events WHERE application_id IS NULL AND created_at > now() - interval \'1 minute\'')).toEqual([])
    // Nobody can open the record again.
    expect((await admin.change(open, { status: 'offer', loadedStatus: 'withdrawn' })).status).toBe(400)
    expect((await admin.change(open, { status: 'refused' })).status).toBe(400)
  })

  it('waits for a status change that is being saved, and then clears its note too', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    const note = `INSERT INTO application_events (application_id, from_status, to_status, note) VALUES ($1, 'sent_to_iec', 'offer', 'Private words')`
    expect(await whileHeld(payload, [`UPDATE applications SET status = 'offer' WHERE id = $1`, id], () => deletePerson(payload, s.id), [[note, id]])).toBe(true)
    const events = await q('SELECT from_status, to_status, note FROM application_events WHERE application_id = $1 ORDER BY created_at DESC LIMIT 2', [id])
    expect(events).toEqual([{ from_status: 'offer', to_status: 'withdrawn', note: 'account deleted' }, { from_status: 'sent_to_iec', to_status: 'offer', note: null }])
  })

  it('a start, a send or a status change at the same moment never leaves an open application without a student', async () => {
    for (let i = 0; i < 5; i++) {
      const s = await applicant(payload)
      const intake = await offering(payload)
      const draft = await s.start()
      await s.answer(draft)
      const sent = await s.sent()
      const [deleted, ...others] = await Promise.all([
        deletePerson(payload, s.id),
        s.post('/applications/start', { offering: intake }),
        s.post(`/applications/${draft}/send`, {}),
        adviser.change(sent, { status: 'offer', statusNote: 'Private words' }),
      ])
      expect(deleted).toBe(true)
      for (const o of others) expect(o.status).toBeLessThan(500)
      const left = await q('SELECT student_id, answers, closed_at, submitted_at FROM applications WHERE student_email = $1', [s.email])
      expect(left.every((r) => r.student_id === null && r.answers === null && r.closed_at && r.submitted_at), JSON.stringify(left)).toBe(true)
      expect(await q(`SELECT note FROM application_events WHERE application_id = $1 AND note = 'Private words'`, [sent])).toEqual([])
    }
  })
})

describe('download my data', () => {
  it('holds the applications with answers, steps and notes, in words, and no staff name', async () => {
    const [s, other] = [await applicant(payload), await applicant(payload)]
    const id = await s.sent((await publish(payload, 'offerings')).id)
    const theirs = await other.sent()
    await adviser.change(id, { status: 'refused', statusNote: 'Grade too low' })
    const { json, text } = await s.post('/accounts/export', { format: 'json', currentPassword: PASSWORD })
    expect(json.applications).toHaveLength(1)
    expect(json.applications[0]).toMatchObject({ id, course: 'MSc Data', campus: 'Main', intakeMonth: 9, intakeYear: 2027, status: 'Refused', outcome: 'refused', answers: ANSWERS })
    expect(json.applications[0].history).toMatchObject([
      { from: 'Started', to: 'Started', by: 'you', note: null },
      { from: 'Started', to: 'Sent to IEC', by: 'you', note: null },
      { from: 'Sent to IEC', to: 'Refused', by: 'IEC', note: 'Grade too low' },
    ])
    for (const secret of [adviser.id, adviser.email, theirs]) expect(text).not.toContain(secret)
  })

  // Tied to a person through `applications`, so the general test in security.export.test.ts does not notice it.
  it('every column of both tables is exported, or withheld on purpose', async () => {
    const columns = async (table: string) => (await q(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`, [table])).map((r) => r.c).sort()
    expect(await columns('applications')).toEqual(
      ['answers', 'campus_name', 'closed_at', 'course_title', 'created_at', 'id', 'intake_month', 'intake_year', 'outcome', 'papers_deleted_at', 'partner_name', 'status', 'submitted_at', 'updated_at',
        'offering_id', 'student_email', 'student_id', 'student_name'].sort(), // withheld: the link to a public page, and copies of the account
    )
    expect(await columns('application_events')).toEqual(
      ['application_id', 'created_at', 'from_status', 'note', 'to_status', 'by_account_id', // as "you" or "IEC"
        'by_user_id', 'id', 'updated_at'].sort(), // withheld: staff, and never changed
    )
    const links = await q(`SELECT DISTINCT conrelid::regclass::text AS t FROM pg_constraint WHERE contype = 'f' AND confrelid IN ('applications'::regclass, 'application_events'::regclass) ORDER BY 1`)
    expect(links.map((l) => l.t)).toEqual(['application_events', 'payload_locked_documents_rels', 'student_documents']) // a new one: add it to deletePerson and exportPerson (documents: both, M8)
  })
})
