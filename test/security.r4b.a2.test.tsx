import { openStaffPage } from './r4b.form.helpers' // first, for its fake browser
import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { open, removeDoc, scan, upload, type Who } from './documents.helpers'
import { breakS3, objects } from './fakeS3'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// A2: "Delete this file". Each test says what it was on the base (6908bca).
// Assumed: the button says "Delete this file", stands in a part that the config names (`admin.components.edit` or a field of type
// "ui"), and calls POST /api/student-documents/:id/delete. How it asks is open: the browser's own question, a dialog of Payload, or
// a question on the page with a button that starts with "Yes", "Delete" or "Confirm".

type Student = Awaited<ReturnType<typeof applicant>>
let payload: Payload
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let admin: typeof adviser
let student: Student
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  adviser = await staffBrowser(payload, 'adviser')
  admin = await staffBrowser(payload, 'admin')
  student = await applicant(payload, { name: 'Ngozi Fakename' })
})
afterEach(() => breakS3())
afterAll(() => payload.destroy())

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const logOf = (id: string) => q('SELECT action, student_id, actor_user_id, actor_account_id FROM document_access_log WHERE document_id = $1 ORDER BY at, action', [id])
const there = async (id: string) => (await q('SELECT 1 FROM student_documents WHERE id = $1', [id])).length === 1
let sentOnce: Promise<string> | undefined // one application for all: a student can have three open ones, and one takes ten files
const file = async (name = 'My transcript.pdf') => {
  const made = await upload(student, await (sentOnce ??= student.sent()), 'transcript_or_certificate', name)
  scan(made.key)
  return made
}
const HOSTILE = [`x' OR 1=1 --`, 'not-an-id', '%00', '..%2F..%2Fusers', '0', 'null', 'undefined', '[object Object]', 'a'.repeat(5_000)]

describe('the server part', () => {
  // green on the base
  it('every role that may not, an Admin without 2-step, one who left, the student after sending, others and visitors: refused, and the file stays', async () => {
    const { id, key } = await file()
    const before = await logOf(id)
    const half = new Browser()
    await half.login((await newStaff(payload, 'admin')).email)
    const halfAdviser = new Browser()
    await halfAdviser.login((await newStaff(payload, 'adviser')).email)
    const gone = await staffBrowser(payload, 'adviser')
    expect((await admin.send('PATCH', `/users/${gone.id}`, { deactivatedAt: '2026-12-01T00:00:00.000Z' })).status).toBe(200)
    const who: [string, Who][] = [
      ...(await Promise.all((['sales', 'editor', 'builder', 'teacher', 'fineanswer'] as const).map(async (role): Promise<[string, Who]> => [role, await staffBrowser(payload, role)]))),
      ['an Admin without 2-step', half], ['an Adviser without 2-step', halfAdviser], ['an Adviser who left', gone],
      ['the student, after sending', student], ['another student', await applicant(payload)], ['a company person', await applicant(payload, { kind: 'company', dateOfBirth: null })], ['a visitor', null],
    ]
    for (const [name, one] of who) {
      const answer = await removeDoc(one, id)
      expect([401, 403, 404, 409], `${name}: ${answer.status}`).toContain(answer.status)
      expect(await there(id), name).toBe(true)
    }
    expect((await removeDoc(student, id)).status, 'the student hears why').toBe(409)
    expect(objects.has(key)).toBe(true)
    expect(await logOf(id)).toEqual(before)
  })

  // green on the base
  it('Payload\'s own delete stays closed, for one and for many', async () => {
    const { id } = await file()
    for (const who of [adviser, admin]) for (const path of [`/student-documents/${id}`, `/student-documents?where[id][equals]=${id}`]) expect((await who.fetch('DELETE', path)).status, path).toBeGreaterThanOrEqual(400)
    expect(await there(id)).toBe(true)
  })

  // green on the base
  it('a wrong id is an ordinary "not found", and deletes nothing', async () => {
    const { id } = await file()
    const count = async () => (await q('SELECT count(*)::int AS n FROM student_documents'))[0].n
    const before = await count()
    for (const wrong of [crypto.randomUUID(), ...HOSTILE.map(encodeURIComponent)]) expect((await removeDoc(adviser, wrong)).status, wrong.slice(0, 40)).toBe(404)
    expect([await count(), await there(id)]).toEqual([before, true])
  })

  // green on the base
  it.each([['an Adviser', () => adviser], ['an Admin', () => admin]])('%s: the file and its bytes go, and the log says who; the same file a second time is "not found" and writes no second line', async (_, who) => {
    const { id, key, filename } = await file()
    await q(`UPDATE student_documents SET scan_status = 'clean' WHERE id = $1`, [id])
    expect((await open(adviser, filename)).status).toBe(302)
    const before = (await logOf(id)).filter((line) => line.actor_user_id) // the student's own lines go with the file
    expect(before).toHaveLength(1)
    expect((await removeDoc(who(), id)).status).toBe(200)
    expect([await there(id), objects.has(key)]).toEqual([false, false])
    const line = { action: 'delete', student_id: student.id, actor_user_id: who().id, actor_account_id: null }
    expect(await logOf(id)).toEqual([...before, line])
    expect((await removeDoc(who(), id)).status).toBe(404)
    expect(await logOf(id)).toEqual([...before, line])
  })

  // green on the base
  it('two people at the same moment: one deletes it, one hears "not found", one line in the log', async () => {
    const { id } = await file()
    const answers = await Promise.all([removeDoc(adviser, id), removeDoc(admin, id), removeDoc(adviser, id)])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 404, 404])
    expect((await logOf(id)).filter((l) => l.action === 'delete')).toHaveLength(1)
  })
})

// Found by the last check of this round: the row went, the screen said "deleted", and the passport was still stored.
describe('a storage that does not delete the file', () => {
  it.each([['refuses', 403], ['is broken', 500], ['cuts the line', 0]])('%s: the file stays in the list, nobody is told that it is gone, and it can be tried again', async (_, status) => {
    const { id, key } = await file()
    const log = await logOf(id)
    breakS3({ when: (line) => line === `DELETE ${key}`, status })
    const page = await openStaffPage(payload, adviser, 'student-documents', id)
    try {
      await page.click(page.buttons(/^delete this file/i)[0])
      await page.until(() => expect(page.sent.map((s) => s.status)).toEqual([503]))
      await page.until(() => expect(page.words()).toMatch(/not deleted.*try again/i))
      expect(page.words()).not.toContain(key)
    } finally {
      await page.close()
    }
    expect([await there(id), objects.has(key), await logOf(id)]).toEqual([true, true, log])
    breakS3()
    expect((await removeDoc(adviser, id)).status).toBe(200)
    expect([await there(id), objects.has(key), (await logOf(id)).filter((l) => l.action === 'delete').length]).toEqual([false, false, 1])
  })

  it('a student hears the same about a file of their own', async () => {
    const own = await upload(student, await student.start(), 'cv', 'My CV.pdf')
    breakS3({ when: (line) => line === `DELETE ${own.key}`, status: 500 })
    const answer = await removeDoc(student, own.id)
    expect([answer.status, await there(own.id)]).toEqual([503, true])
    expect(answer.json.errors[0].message).toMatch(/not deleted.*try again/i)
  })
})

describe('the button on the page of the file', () => {
  type Page = Awaited<ReturnType<typeof openStaffPage>>
  const DELETE = /^delete this file/i
  const press = async (page: Page) => {
    const [button] = page.buttons(DELETE)
    expect(button, page.words()).toBeDefined()
    const [before, old] = [page.words(), page.buttons(/./).filter((b) => b !== button)]
    await page.click(button)
    // The question, wherever it is asked.
    return { old, question: `${page.asked.join(' ')} ${page.words() === before ? '' : page.words()}` }
  }
  const calls = (page: Page) => page.sent.map((s) => `${s.method} ${s.path}`)

  // red on the base: there is no button
  it.each([['an Adviser', () => adviser], ['an Admin', () => admin]])('%s: it asks once with the file, the student and what it means, and then the file is gone', async (_, who) => {
    const { id } = await file('Leaving Cert <b>2019</b>.pdf')
    const page = await openStaffPage(payload, who(), 'student-documents', id)
    try {
      const { old, question } = await press(page)
      expect(question).toContain('Leaving Cert <b>2019</b>.pdf')
      expect(question).toContain('Ngozi Fakename')
      expect(question).toMatch(/brought back|undone|get it back/i)
      expect(question).toMatch(/\b(write|message)\b/i)
      if (!page.asked.length) {
        expect(calls(page), 'nothing goes out before the answer').toEqual([])
        expect(await page.dialog(/^(yes|delete|confirm)/i, old), question).toBe(true)
      }
      await page.until(() => expect(calls(page)).toEqual([`POST /student-documents/${id}/delete`]))
      expect(page.asked.length, 'it asks once').toBeLessThanOrEqual(1)
      expect(page.sent[0].status).toBe(200)
      expect(await there(id)).toBe(false)
      expect((await logOf(id)).at(-1)).toMatchObject({ action: 'delete', actor_user_id: who().id })
    } finally {
      await page.close()
    }
  })

  // red on the base: there is no button
  it('"no" deletes nothing', async () => {
    const { id } = await file()
    const page = await openStaffPage(payload, adviser, 'student-documents', id)
    try {
      page.answer(false)
      const { old } = await press(page)
      if (!page.asked.length) expect(await page.dialog(/^(no|cancel|keep)/i, old)).toBe(true)
      await page.settle(100)
      expect([calls(page), await there(id)]).toEqual([[], true])
    } finally {
      await page.close()
    }
  })

  // red on the base: there is no button
  it('a file that a colleague deleted meanwhile: the page says that it did not work or that it is gone, and does not break', async () => {
    const { id } = await file()
    const page = await openStaffPage(payload, adviser, 'student-documents', id)
    try {
      expect((await removeDoc(admin, id)).status).toBe(200)
      const { old } = await press(page)
      if (!page.asked.length) await page.dialog(/^(yes|delete|confirm)/i, old)
      await page.until(() => expect(page.sent.map((s) => s.status)).toEqual([404]))
      await page.until(() => expect(page.words()).toMatch(/not found|gone|already|not deleted/i))
      expect((await logOf(id)).filter((l) => l.action === 'delete')).toHaveLength(1)
    } finally {
      await page.close()
    }
  })

  // green on the base: Payload draws no page for somebody who cannot read the row, so there is no button either
  it('Sales, an Editor and an Admin without 2-step cannot open the page of the file', async () => {
    const { id } = await file()
    const half = new Browser()
    await half.login((await newStaff(payload, 'admin')).email)
    for (const who of [await staffBrowser(payload, 'sales'), await staffBrowser(payload, 'editor'), half]) expect([403, 404]).toContain((await who.send('GET', `/student-documents/${id}?depth=0`)).status)
  })
})
