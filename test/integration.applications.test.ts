import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { lockStudent } from '../src/collections/Applications'
import { seedStatuses } from '../src/db/applications'
import { ANSWERS, applicant, offering, staffBrowser, whileHeld } from './applications.helpers'
import { PASSWORD, api, fakeMail, newEmail, settle, tokenIn, waiting } from './accounts.helpers'
import { op, publish, uid } from './facts.helpers'
import { payloadInstance, staff, withEmptySettings } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let admin: typeof adviser
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  adviser = await staffBrowser(payload, 'adviser')
  admin = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const events = (id: string) => q('SELECT from_status, to_status, by_user_id, by_account_id, note FROM application_events WHERE application_id = $1 ORDER BY created_at', [id])

describe('a student applies', () => {
  it('starts from an intake, saves unfinished answers, sends, and an adviser brings it to the end', async () => {
    const s = await applicant(payload, { name: 'Test Applicant' })
    const intake = await publish(payload, 'offerings')
    const id = await s.start(intake.id)
    expect(await s.read(id)).toMatchObject({
      status: 'started', student: s.id, offering: intake.id, studentName: 'Test Applicant', studentEmail: s.email,
      courseTitle: 'MSc Data', campusName: 'Main', intakeMonth: 9, intakeYear: 2027, answers: null, submittedAt: null, closedAt: null, outcome: null,
    })

    expect((await s.answer(id, { nationality: 'Example' })).status).toBe(200)
    const early = await s.post(`/applications/${id}/send`, {})
    expect(early.status).toBe(400)
    expect(early.json.errors[0].data.errors.map((e: { path: string }) => e.path)).toEqual(['qualification', 'qualificationGrade', 'qualificationYear', 'englishTest', 'workExperience', 'studyGaps', 'payment'])

    expect((await s.answer(id)).status).toBe(200)
    expect((await s.post(`/applications/${id}/send`, {})).status).toBe(200)
    const sent = await s.read(id)
    expect(sent).toMatchObject({ status: 'sent_to_iec', answers: ANSWERS, closedAt: null })
    expect(Date.parse(sent.submittedAt)).toBeGreaterThan(Date.now() - 60_000)

    // What was sent stays as it is.
    for (const [path, body] of [['answers', { answers: {} }], ['send', {}], ['delete', {}]] as const) expect((await s.post(`/applications/${id}/${path}`, body)).status, path).toBe(409)

    expect((await adviser.change(id, { status: 'offer', statusNote: ' Good news ' })).status).toBe(200)
    expect((await adviser.change(id, { status: 'enrolled' })).body.doc).toMatchObject({ status: 'enrolled', outcome: 'enrolled', answers: ANSWERS, submittedAt: sent.submittedAt })
    expect((await s.read(id)).closedAt).toBeTruthy()
    expect(await events(id)).toEqual([
      { from_status: 'started', to_status: 'started', by_user_id: null, by_account_id: s.id, note: null },
      { from_status: 'started', to_status: 'sent_to_iec', by_user_id: null, by_account_id: s.id, note: null },
      { from_status: 'sent_to_iec', to_status: 'offer', by_user_id: adviser.id, by_account_id: null, note: 'Good news' },
      { from_status: 'offer', to_status: 'enrolled', by_user_id: adviser.id, by_account_id: null, note: null },
    ])
  })

  it('an unsent one can be deleted with its history, which frees the place', async () => {
    const s = await applicant(payload)
    const intake = await offering(payload)
    const ids = [await s.start(intake), await s.start(), await s.start()]
    expect((await s.post('/applications/start', { offering: await offering(payload) })).status).toBe(409)
    expect((await s.post(`/applications/${ids[0]}/delete`, {})).status).toBe(200)
    expect(await q('SELECT 1 FROM applications WHERE id = $1', [ids[0]])).toEqual([])
    expect(await q('SELECT 1 FROM application_events WHERE application_id = $1 OR application_id IS NULL AND by_account_id = $2', [ids[0], s.id])).toEqual([])
    await s.start(intake)
  })

  it('one open application per intake; another intake of the course is another application; a closed one leaves room', async () => {
    const s = await applicant(payload)
    const first = await publish(payload, 'offerings')
    const other = await op(payload, 'create', 'offerings', { ...first, id: undefined, intakeMonth: 1, intakeYear: 2028, _status: 'published' })
    const id = await s.sent(first.id)
    const again = await s.post('/applications/start', { offering: first.id })
    expect([again.status, again.text]).toEqual([409, expect.stringContaining('already have an open application')])
    await s.start(other.id)
    await adviser.change(id, { status: 'withdrawn' })
    await s.start(first.id)
    // The database itself refuses a second open one, also past the hook.
    const copy = `INSERT INTO applications (status, student_id, offering_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year)
      VALUES ('started', $1, $2, 'n', 'e', 'p', 'c', 'c', 1, 2028)`
    await expect(q(copy, [s.id, first.id])).rejects.toThrow('applications_one_open_idx')
  })

  it('only for an intake the public sees, whose deadline and month have not passed', async () => {
    const s = await applicant(payload)
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString()
    const closedCourse = await publish(payload, 'offerings')
    await op(payload, 'update', 'courses', { archivedAt: day(0), _status: 'published' }, { id: closedCourse.course as string })
    const hiddenCampus = await publish(payload, 'offerings')
    await q(`UPDATE campuses SET _status = 'draft' WHERE id = $1`, [hiddenCampus.campus])
    const past = await offering(payload, { intakeYear: 2026, intakeMonth: 1 })
    const refused = [uid(), closedCourse.id, hiddenCampus.id, past, await offering(payload, { _status: 'draft' }), await offering(payload, { applicationDeadline: day(-2) })]
    const answers = await Promise.all(refused.map((id) => s.post('/applications/start', { offering: id })))
    expect(new Set(answers.map((a) => `${a.status} ${a.text}`)).size).toBe(1)
    expect(answers[0].status).toBe(404)
    const id = await s.start(await offering(payload, { applicationDeadline: new Date().toISOString() })) // the last day counts

    // Started in time, sent too late.
    await s.answer(id)
    await q(`UPDATE offerings SET application_deadline = now() - interval '2 days' WHERE id = (SELECT offering_id FROM applications WHERE id = $1)`, [id])
    expect((await s.post(`/applications/${id}/send`, {})).status).toBe(409)
    expect((await s.read(id)).status).toBe('started')
  })
})

describe('at most 3 open', () => {
  it('10 at once for 10 intakes, with 2 open already: exactly 1 wins', async () => {
    const s = await applicant(payload)
    await s.start()
    await s.sent()
    const intakes = await Promise.all(Array.from({ length: 10 }, () => offering(payload)))
    const answers = await Promise.all(intakes.map((id) => s.post('/applications/start', { offering: id })))
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(9).fill(409)])
    expect(await q('SELECT count(*)::int AS n FROM applications WHERE student_id = $1 AND closed_at IS NULL', [s.id])).toEqual([{ n: 3 }])
  })

  it('the lock refuses to work outside a transaction', async () => {
    const s = await applicant(payload)
    const req = await createLocalReq({}, payload)
    await expect(lockStudent(req, s.id)).rejects.toThrow('transaction')
  })

  it('server code cannot pass the limit either, and needs a student', async () => {
    const s = await applicant(payload)
    const company = await applicant(payload, { kind: 'company' })
    for (let i = 0; i < 3; i++) await s.start()
    const copy = { partnerName: 'p', courseTitle: 'c', campusName: 'c', intakeMonth: 1, intakeYear: 2028 }
    for (const student of [s.id, company.id, uid(), undefined]) {
      await expect(op(payload, 'create', 'applications', { ...copy, student, offering: await offering(payload) }), String(student)).rejects.toThrow(/open applications|student account/)
    }
  })
})

describe('staff change the status', () => {
  it('refuses a step that makes no sense, and stores nothing', async () => {
    const s = await applicant(payload)
    const draft = await s.start()
    const sent = await s.sent()
    const closed = await s.sent()
    expect((await adviser.change(closed, { status: 'refused' })).status).toBe(200)
    const before = await q('SELECT * FROM applications WHERE student_id = $1 ORDER BY id', [s.id])
    const cases: [string, object][] = [
      [draft, { status: 'sent_to_iec' }],
      [draft, { status: 'withdrawn' }],
      [sent, { status: 'started' }],
      [sent, { status: 'no_such_status' }],
      [sent, { status: '' }],
      [sent, { status: null }],
      [sent, { status: { a: 1 } }],
      [sent, { statusNote: 'a note alone' }],
      [sent, { status: 'offer', statusNote: 'x'.repeat(501) }],
      [sent, { status: 'offer', statusNote: { a: 1 } }],
      ...['\u0000', 'a\u0007b', '\ud800'].map((statusNote): [string, object] => [sent, { status: 'offer', statusNote }]),
      [closed, { status: 'offer' }],
    ]
    for (const [id, data] of cases) expect((await adviser.change(id, data)).status, JSON.stringify(data)).toBe(400)
    expect(await q('SELECT * FROM applications WHERE student_id = $1 ORDER BY id', [s.id])).toEqual(before)
    expect(await events(sent)).toHaveLength(2)
    await settle()
    expect(mail.filter((m) => m.to === s.email)).toHaveLength(2) // one sent; the other was refused before its first email went out
  })

  it('the note can be typed on the staff screen, and the copied details cannot', () => {
    const fields = payload.collections.applications.config.fields as { name: string; admin?: { readOnly?: boolean }; access?: { update?: () => unknown } }[]
    const open = fields.filter((f) => !f.admin?.readOnly && f.access?.update?.() !== false).map((f) => f.name)
    expect(open).toEqual(['studentLinks', 'status', 'statusNote', 'history', 'updatedAt']) // the first is only drawn, Payload sets the last itself
  })

  it('a closed one can be corrected to another ending, and keeps its first closing date', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    await adviser.change(id, { status: 'refused' })
    const { closedAt } = await s.read(id)
    expect((await adviser.change(id, { status: 'withdrawn' })).body.doc).toMatchObject({ status: 'withdrawn', outcome: 'withdrawn', closedAt })
  })

  it('a save that changes nothing writes no event and sends no email', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    await settle()
    mail.length = 0
    for (const data of [{}, { status: 'sent_to_iec' }]) expect((await adviser.change(id, data)).status).toBe(200)
    await settle()
    expect(mail).toEqual([])
    expect(await events(id)).toHaveLength(2)
  })

  it('two advisers at once: both steps are in the history, each from the step before it', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    await Promise.all([adviser.change(id, { status: 'documents_needed' }), adviser.change(id, { status: 'sent_to_university' })])
    const [, , a, b] = await events(id)
    expect(a.from_status).toBe('sent_to_iec')
    expect(b.from_status).toBe(a.to_status)
    expect((await s.read(id)).status).toBe(b.to_status)
  })

  it.each([[{}, 'documents_needed'], [{ status: 'offer' }, 'offer']])('a save (%j) that began before something else changed does not bring the old values back', async (data, status) => {
    const s = await applicant(payload)
    const id = await s.sent()
    const read = payload.db.findOne
    const late = vi.spyOn(payload.db, 'findOne').mockImplementation((async (args: Parameters<typeof read>[0]) => {
      const row = await read.call(payload.db, args)
      if (args.collection === 'applications') {
        late.mockRestore()
        await q(`UPDATE accounts SET name = 'New Name' WHERE id = $1`, [s.id]) // the trigger changes the copy
        await q(`UPDATE applications SET answers = NULL, status = 'documents_needed' WHERE id = $1`, [id])
      }
      return row
    }) as typeof read)
    expect((await adviser.change(id, data)).status).toBe(200)
    expect(await q('SELECT status, student_name, answers FROM applications WHERE id = $1', [id])).toEqual([{ status, student_name: 'New Name', answers: null }])
  })

  it('a status Admin added works, and one that closes without an outcome counts as "other"', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    const [{ id: parent }] = await q('SELECT id FROM site_settings')
    await q(`INSERT INTO site_settings_application_statuses (_order, _parent_id, id, key, label, is_closing) VALUES (99, $1, 'test-extra', 'test_extra', 'Extra', true)`, [parent])
    try {
      expect((await adviser.change(id, { status: 'test_extra' })).body.doc).toMatchObject({ outcome: 'other' })
    } finally {
      await q(`DELETE FROM site_settings_application_statuses WHERE id = 'test-extra'`)
    }
  })
})

// The form sends every field, so an old screen sends an old status. It also sends the status it was loaded with.
describe('a save from an old screen', () => {
  const state = async (id: string) => [await q('SELECT * FROM applications WHERE id = $1', [id]), await events(id)]
  const atOffer = async () => {
    const id = await (await applicant(payload)).sent()
    await adviser.change(id, { status: 'offer' })
    return { id, form: (await admin.send('GET', `/applications/${id}`)).body as { status: string; loadedStatus: string } }
  }

  it.each(['refused', 'documents_needed'])('is refused as a whole when the status became %s meanwhile', async (meanwhile) => {
    const { id, form } = await atOffer()
    expect(form).toMatchObject({ status: 'offer', loadedStatus: 'offer' })
    await adviser.change(id, { status: meanwhile })
    const before = await state(id)
    await settle()
    mail.length = 0
    for (const data of [{ ...form, statusNote: 'Only a note' }, { ...form, status: 'sent_to_university' }, { ...form, status: 'enrolled' }, form, { loadedStatus: 'offer' }, { status: meanwhile, loadedStatus: 'offer' }]) {
      const { status, body } = await admin.change(id, data)
      expect([status, JSON.stringify(body)], JSON.stringify(data).slice(-80)).toEqual([400, expect.stringContaining('Reload the page')])
    }
    await settle()
    expect([await state(id), mail]).toEqual([before, []])
  })

  it('waits for an Adviser who is just closing it, and is then refused', async () => {
    const { id, form } = await atOffer()
    const closing = `UPDATE applications SET status = 'refused', closed_at = now(), outcome = 'refused' WHERE id = $1`
    const late = await whileHeld(payload, [closing, id], () => admin.change(id, { ...form, statusNote: 'Only a note' }))
    expect([late.status, JSON.stringify(late.body)]).toEqual([400, expect.stringContaining('Reload the page')])
    expect(await q('SELECT status, outcome FROM applications WHERE id = $1', [id])).toEqual([{ status: 'refused', outcome: 'refused' }])
  })

  it('an Adviser closing and an Admin reopening at once, both from Refused: exactly 1 wins', async () => {
    for (let i = 0; i < 5; i++) {
      const id = await (await applicant(payload)).sent()
      await adviser.change(id, { status: 'refused' })
      const loadedStatus = 'refused'
      const [closing, reopening] = await Promise.all([adviser.change(id, { status: 'withdrawn', loadedStatus }), admin.change(id, { status: 'offer', loadedStatus })])
      expect([closing.status, reopening.status].sort()).toEqual([200, 400])
      const [row] = await q('SELECT status, closed_at IS NULL AS open FROM applications WHERE id = $1', [id])
      expect(row).toEqual(reopening.status === 200 ? { status: 'offer', open: true } : { status: 'withdrawn', open: false })
    }
  })

  it('two saves in a row on one screen: each answer holds the status for the next', async () => {
    const { id, form } = await atOffer()
    const first = (await admin.change(id, { ...form, status: 'refused' })).body.doc
    expect(first).toMatchObject({ status: 'refused', loadedStatus: 'refused' })
    const second = (await admin.change(id, { ...first, status: 'offer', statusNote: 'Wrong click' })).body.doc
    expect(second).toMatchObject({ status: 'offer', loadedStatus: 'offer', closedAt: null })
    expect((await admin.change(id, { ...second, status: 'enrolled' })).status).toBe(200)
  })

  it('opening a closed one needs the loaded status on every path; other changes do not', async () => {
    const { id } = await atOffer()
    expect((await adviser.change(id, { status: 'refused' })).status).toBe(200)
    const before = await state(id)
    for (const more of [{}, { loadedStatus: null }, { loadedStatus: '' }, { loadedStatus: ['refused'] }, { loadedStatus: 'no_such_status' }]) {
      expect((await admin.change(id, { status: 'offer', ...more })).status, JSON.stringify(more)).toBe(400)
    }
    const mutation = (data: string) => admin.graphql(`mutation { updateApplication(id: "${id}", data: { ${data} }) { status loadedStatus } }`)
    expect((await mutation('status: "offer"')).errors).toHaveLength(1)
    expect((await mutation('status: "offer", loadedStatus: "offer"')).errors).toHaveLength(1)
    const local = { collection: 'applications', id, data: { status: 'offer' }, user: { ...staff(admin.id, 'admin') } } as never
    await expect(payload.update(local)).rejects.toThrow('status')
    expect(await state(id)).toEqual(before)
    expect((await mutation('status: "offer", loadedStatus: "refused"')).data).toEqual({ updateApplication: { status: 'offer', loadedStatus: 'offer' } })
  })
})

describe('an Admin opens a closed application again', () => {
  const row = async (id: string) => (await q('SELECT * FROM applications WHERE id = $1', [id]))[0]
  const closed = async (s: Awaited<ReturnType<typeof applicant>>, intake?: string) => {
    const id = await s.sent(intake)
    await adviser.change(id, { status: 'refused' })
    return id
  }
  const reopen = (id: string, status = 'documents_needed', loadedStatus = 'refused') => admin.change(id, { status, loadedStatus, statusNote: 'Closed by mistake' })

  it('it is open as before, also after the deadline, with one step in the history and one email, and the next closing sets a new date', async () => {
    const s = await applicant(payload)
    const id = await closed(s)
    await q(`UPDATE applications SET closed_at = '2026-01-01' WHERE id = $1`, [id])
    await q(`UPDATE offerings SET application_deadline = now() - interval '2 days' WHERE id = (SELECT offering_id FROM applications WHERE id = $1)`, [id])
    await settle()
    mail.length = 0
    const before = await row(id)
    expect((await reopen(id)).body.doc).toMatchObject({ status: 'documents_needed', closedAt: null, outcome: null })
    expect(await row(id)).toEqual({ ...before, status: 'documents_needed', closed_at: null, outcome: null, updated_at: expect.any(Date) })
    expect((await events(id)).slice(3)).toEqual([{ from_status: 'refused', to_status: 'documents_needed', by_user_id: admin.id, by_account_id: null, note: 'Closed by mistake' }])
    await settle()
    expect(mail.map((m) => [m.to, m.subject])).toEqual([[s.email, 'Something changed in your account']])

    expect((await adviser.change(id, { status: 'enrolled' })).body.doc.outcome).toBe('enrolled')
    expect((await row(id)).closed_at.getTime()).toBeGreaterThan(Date.now() - 60_000)
  })

  it('from each ending to each open status but Started', async () => {
    const id = await (await applicant(payload)).sent()
    for (const [ending, open] of [['enrolled', 'sent_to_iec'], ['refused', 'sent_to_university'], ['withdrawn', 'offer']]) {
      await adviser.change(id, { status: ending })
      expect((await reopen(id, 'started', ending)).status, ending).toBe(400)
      expect((await reopen(id, open, ending)).body.doc, ending).toMatchObject({ status: open, closedAt: null, outcome: null })
    }
  })

  it('says why not, and changes nothing: 3 open, the same intake open, papers deleted, account deleted', async () => {
    const [full, same, old, gone] = await Promise.all([1, 2, 3, 4].map(() => applicant(payload)))
    const a = await closed(full)
    for (let i = 0; i < 3; i++) await full.start()
    const intake = await offering(payload)
    const b = await closed(same, intake)
    await same.start(intake)
    const c = await closed(old)
    await q('UPDATE applications SET papers_deleted_at = now() WHERE id = $1', [c])
    const d = await closed(gone)
    await deletePerson(payload, gone.id)
    await settle()
    mail.length = 0
    for (const [id, why] of [[a, '3 open applications'], [b, 'same course and intake'], [c, 'papers'], [d, 'deleted their account']]) {
      const [before, steps] = [await row(id), await events(id)]
      const { status, body } = await reopen(id)
      expect([status, JSON.stringify(body)], why).toEqual([400, expect.stringContaining(why)])
      expect([await row(id), await events(id)], why).toEqual([before, steps])
    }
    await settle()
    expect(mail).toEqual([])
  })

  it('with one free place, a reopening and the student starting others at once: exactly 1 wins', async () => {
    for (let i = 0; i < 3; i++) {
      const s = await applicant(payload)
      const [a, b] = [await closed(s), await closed(s)]
      await s.start()
      await s.start()
      const intakes = await Promise.all([1, 2, 3].map(() => offering(payload)))
      const answers = await Promise.all([reopen(a), ...intakes.map((id) => s.post('/applications/start', { offering: id })), reopen(b)])
      expect(answers.filter((x) => x.status === 200)).toHaveLength(1)
      for (const x of answers) expect([200, 400, 409]).toContain(x.status)
      expect(await q('SELECT count(*)::int AS n FROM applications WHERE student_id = $1 AND closed_at IS NULL', [s.id])).toEqual([{ n: 3 }])
    }
  })

  it('a reopening and a new start for the same intake at once: exactly 1 wins', async () => {
    for (let i = 0; i < 3; i++) {
      const s = await applicant(payload)
      const intake = await offering(payload)
      const id = await closed(s, intake)
      const answers = await Promise.all([reopen(id), s.post('/applications/start', { offering: intake })])
      expect(answers.map((x) => x.status === 200).sort()).toEqual([false, true])
      for (const x of answers) expect([200, 400, 409]).toContain(x.status)
    }
  })

  it('waits for a start that is being saved, with the account locked before the application', async () => {
    const s = await applicant(payload)
    const id = await closed(s)
    const start = `INSERT INTO applications (status, student_id, offering_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year)
      SELECT 'started', student_id, offering_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year FROM applications WHERE id = $1`
    const late = await whileHeld(payload, ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', s.id], () => reopen(id), [['SELECT 1 FROM applications WHERE id = $1 FOR UPDATE NOWAIT', id], [start, id]])
    expect([late.status, JSON.stringify(late.body)]).toEqual([400, expect.stringContaining('same course and intake')])
  })
})

describe('emails', () => {
  it('each change sends the student one line without details, and Admins hear of a new application', async () => {
    const s = await applicant(payload, { name: 'Private Name' })
    const id = await s.start()
    await settle()
    expect(mail).toEqual([]) // starting is no news
    await s.answer(id)
    await s.post(`/applications/${id}/send`, {})
    await adviser.change(id, { status: 'refused', statusNote: 'Private note' })
    expect(mail, 'not before the answer is out').toEqual([])
    await settle() // the one for "sent" is dropped, because the status has changed again since
    const toStudent = mail.filter((m) => m.to === s.email)
    expect(toStudent.map((m) => m.subject)).toEqual(['Something changed in your account'])
    const staffMail = () => mail.filter((m) => m.subject === 'A new application is waiting')
    expect(staffMail()).toEqual([]) // it has been decided already, so it waits for nobody
    await s.sent()
    await settle()
    const toStaff = staffMail()
    expect(toStaff).toHaveLength(1)
    expect(toStaff[0].to).toContain(admin.email)
    expect(toStaff[0].to).not.toContain(adviser.email)
    for (const word of ['Private', 'MSc', 'Main', 'efused', s.email, id]) expect(JSON.stringify(mail.map((m) => [m.subject, m.html])), word).not.toContain(word)
  })

  it('nothing goes out for an account deleted meanwhile', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    await settle()
    mail.length = 0
    await adviser.change(id, { status: 'withdrawn' })
    await deletePerson(payload, s.id)
    await settle()
    expect(mail).toEqual([])
  })
})

it('the copied name and email follow the account, by each way they can change', async () => {
  const s = await applicant(payload)
  const id = await s.sent()
  await api('PATCH', `/accounts/${s.id}`, { name: 'Changed Name' }, { cookie: s.cookie })
  expect(await s.read(id)).toMatchObject({ studentName: 'Changed Name', studentEmail: s.email })
  const email = newEmail()
  await s.post('/accounts/change-email', { email, currentPassword: PASSWORD })
  await settle()
  expect((await api('POST', '/accounts/confirm-email-change', { token: tokenIn(mail.find((m) => m.to === email)), password: PASSWORD })).status).toBe(200)
  expect(await s.read(id)).toMatchObject({ studentName: 'Changed Name', studentEmail: email })
})

describe('the status list', () => {
  const KEYS = ['started', 'sent_to_iec', 'documents_needed', 'sent_to_university', 'offer', 'enrolled', 'refused', 'withdrawn']

  it('a migrated database has the eight, and students get their labels only', async () => {
    const s = await applicant(payload)
    const { json } = await s.get('/applications/statuses')
    expect(json.statuses.map((x: { key: string }) => x.key)).toEqual(KEYS)
    expect(json.statuses[1]).toEqual({ key: 'sent_to_iec', label: 'Sent to IEC' })
  })

  it('the migration fills an empty database, and adds only what is missing to a list in use', () =>
    withEmptySettings(payload, async (req) => {
      const { db } = (payload.db as never as { sessions: Record<string, { db: { execute: (s: unknown) => Promise<{ rows: Record<string, unknown>[] }> } }> }).sessions[String(req.transactionID)]
      await db.execute(seedStatuses)
      const list = async () => (await payload.findGlobal({ slug: 'site-settings', req })).applicationStatuses!
      expect((await list()).map((x) => [x.key, x.isClosing, x.defaultOutcome])).toEqual(KEYS.map((k, i) => [k, i > 4, i > 4 ? k : null]))
      await db.execute(sql`DELETE FROM site_settings_application_statuses WHERE key <> 'offer'`)
      await db.execute(sql`UPDATE site_settings_application_statuses SET label = 'Our own word', is_closing = true, default_outcome = 'other'`)
      await db.execute(seedStatuses)
      await db.execute(seedStatuses)
      expect((await list()).map((x) => x.key).sort()).toEqual([...KEYS].sort())
      expect((await list())[0]).toMatchObject({ key: 'offer', label: 'Our own word', isClosing: false, defaultOutcome: null }) // whether it closes is ours, the word is theirs
    }))

  // A refused save ends its transaction, so each case gets its own.
  it.each([
    ['one of the eight', 'offer', null, false],
    ['one of ours that an application has', 'on_hold', 'on_hold', false],
    ['one of ours that no application has', 'on_hold', 'offer', true],
  ])('whether a status closes: %s', (_, key, used, changes) =>
    withEmptySettings(payload, async (req) => {
      const save = (isClosing: boolean) => payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses: [{ key, label: 'A label', isClosing }] }, req })
      await save(false)
      const { db } = (payload.db as never as { sessions: Record<string, { db: { execute: (s: unknown) => Promise<unknown> } }> }).sessions[String(req.transactionID)]
      await db.execute(sql`DELETE FROM application_events; DELETE FROM applications`) // of other tests; undone at the end
      if (used) {
        await db.execute(sql`INSERT INTO applications (status, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, submitted_at)
          VALUES (${used}, 'n', 'n@test.invalid', 'p', 'c', 'c', 1, 2028, now())`)
      }
      if (changes) expect((await save(true)).applicationStatuses).toMatchObject([{ key, isClosing: true }])
      else await expect(save(true)).rejects.toThrow('closes the application')
    }))

  it('a change of status waits for settings that are being saved, and follows the new ones', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    const [{ id: parent }] = await q('SELECT id FROM site_settings')
    await q(`INSERT INTO site_settings_application_statuses (_order, _parent_id, id, key, label, is_closing) VALUES (99, $1, 'test-turned', 'test_turned', 'Turned', true)`, [parent])
    try {
      const turn: [string, string] = ['UPDATE site_settings_application_statuses SET is_closing = false WHERE id = $1', 'test-turned']
      const changed = await whileHeld(payload, ['UPDATE site_settings SET updated_at = now() WHERE id = $1', parent], () => adviser.change(id, { status: 'test_turned' }), [turn])
      expect(changed.body.doc).toMatchObject({ status: 'test_turned', closedAt: null, outcome: null })
    } finally {
      await q(`DELETE FROM site_settings_application_statuses WHERE id = 'test-turned'`)
    }
  })
})
