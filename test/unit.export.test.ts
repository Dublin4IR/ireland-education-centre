import type { ExecFileOptions } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { exportPdf, PDF_CASES, PDF_FILES, PDF_MESSAGES, PDF_QUOTES, PDF_SIGN_INS, sections } from '../src/accounts/exportPdf'
import type { PersonExport } from '../src/accounts/exportPerson'

const started = vi.hoisted(() => [] as ExecFileOptions[])
vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  return { ...real, execFile: (...args: [string, string[], ExecFileOptions, () => void]) => (started.push(args[2]), real.execFile(...args)) }
})

const AT = '2026-07-01T11:30:00.000Z'
const person = (account: object = {}, more: object = {}) =>
  ({
    exportedAt: AT,
    privacyInformation: 'See the privacy notice.',
    account: { name: 'Test Student', dateOfBirth: '2000-01-31', phone: null, marketingConsent: false, lastSigninAt: AT, ...account },
    savedItems: [],
    applications: [],
    quoteRequests: { total: 0, newest: [] },
    signups: [],
    companies: [],
    sessions: [],
    signIns: { total: 0, newest: [] },
    consultations: [],
    messages: { total: 0, newest: [] },
    documents: [],
    ...more,
  }) as unknown as PersonExport

it('writes values for people: Irish time, yes or no, and "Not given"', () => {
  const [{ rows }] = sections(person())
  expect(rows.map((r) => r[0])).toEqual(['Name', 'Date of birth', 'Phone', 'Marketing consent', 'Last signin at'])
  expect(rows.map((r) => r[1]).slice(0, 4)).toEqual(['Test Student', '2000-01-31', 'Not given', 'No'])
  expect(rows[4][1]).toMatch(/1 July 2026.*12:30/) // summer time
})

it('writes the day an unused account goes as a time too', () => {
  const [{ rows }] = sections(person({ dormantDeleteAfter: AT }))
  expect(rows[5]).toEqual(['Dormant delete after', expect.stringMatching(/1 July 2026.*12:30/)])
})

it('leaves what the student typed as it is, even when it looks like a time', () => {
  const [{ rows }] = sections(person({ name: AT, country: '2026-99-99T99Z' }))
  expect([rows[0][1], rows[5][1]]).toEqual([AT, '2026-99-99T99Z'])
})

it('says so when a saved item has left the site, and when sign-ins are cut', () => {
  const newest = Array.from({ length: PDF_SIGN_INS + 1 }, () => ({ at: AT, success: true }))
  const all = sections(person({}, { savedItems: [{ kind: 'course', id: null, title: null, savedAt: AT }], signIns: { total: 5000, newest } }))
  expect(all[1].rows[0].slice(0, 2)).toEqual(['Course', 'No longer offered'])
  expect(all.map((s) => s.title)).toEqual(['Your account', 'Saved courses and scholarships', 'Consultations', 'Applications', 'Messages', 'Documents you uploaded or IEC added (names only)', 'Quote requests you sent', 'News sign-ups', 'Sessions', 'Sign-ins'])
  expect(all[9].rows).toHaveLength(PDF_SIGN_INS)
  expect(all[9].note).toContain('50 of 5000')
})

it('prints each application with every question, its steps and the notes', () => {
  const history = [{ at: AT, from: 'Sent to IEC', to: 'Offer', by: 'IEC', note: 'A note' }]
  const answers = { englishTest: 'not_yet', payment: 'self', studyGaps: AT }
  const all = sections(person({}, { applications: [{ id: 'x', course: 'MSc Data', status: 'Offer', sentAt: AT, closedAt: null, answers, history }] }))
  const [facts, steps] = all.slice(3)
  expect([facts.title, steps.title]).toEqual(['Application 1: MSc Data', 'Application 1: history'])
  const value = Object.fromEntries(facts.rows)
  expect(value).toMatchObject({ Course: 'MSc Data', 'Closed at': 'Not given', 'English test': 'Not yet', 'How they will pay': 'Self', 'Study gaps': AT, Nationality: 'Not given' })
  expect(value['Sent at']).toMatch(/1 July 2026/)
  expect(steps.rows[0].slice(1)).toEqual(['Sent to IEC', 'Offer', 'IEC', 'A note'])
})

it('lists consultations and messages, and says so when messages are cut', () => {
  const consultations = [{ startsAt: AT, lengthMinutes: 30, adviserName: 'Ann', bookedAt: AT, bookedByStaff: true, withdrawnAt: null }, { startsAt: AT, lengthMinutes: 30, adviserName: 'Ann', bookedAt: AT, bookedByStaff: false, withdrawnAt: null }]
  const newest = Array.from({ length: PDF_MESSAGES + 1 }, (_, i) => ({ from: i ? 'you' : 'iec', senderName: i ? null : 'Ann', sentAt: AT, readAt: null, text: AT }))
  const all = sections(person({}, { consultations, messages: { total: 900, newest } }))
  expect(all[2].rows.map((r) => r.slice(1))).toEqual(['IEC staff', 'You'].map((by) => ['30', 'Ann', expect.stringContaining('12:30'), by, 'No']))
  expect(all[4].rows).toHaveLength(PDF_MESSAGES)
  expect(all[4].rows.slice(0, 2).map((r) => r.slice(1))).toEqual([['Ann (IEC)', 'No', AT], ['You', 'No', AT]]) // the text stays as typed
  expect(all[4].note).toContain(`${PDF_MESSAGES} of 900`)
  const long = newest.map((m) => ({ ...m, text: 'a\n'.repeat(2500) }))
  expect(sections(person({}, { messages: { total: 201, newest: long } }))[4]).toMatchObject({ rows: [expect.anything()], note: expect.stringContaining('newest 1 of 201') })
  for (const end of ['\r', '\r\n', '\u2028', '\u2029']) {
    const rows = newest.map((m) => ({ ...m, text: `a${end.repeat(Math.floor(4998 / end.length))}a` }))
    expect(sections(person({}, { messages: { total: 201, newest: rows } }))[4].rows.length, JSON.stringify(end)).toBeGreaterThan(0)
    expect(sections(person({}, { messages: { total: 201, newest: rows } }))[4].rows.length, JSON.stringify(end)).toBeLessThan(3)
  }
})

it('long applications leave less room for messages, and always one', () => {
  const newest = Array.from({ length: 150 }, () => ({ from: 'you', senderName: null, sentAt: AT, readAt: null, text: 'a'.repeat(1500) }))
  const shown = (steps: number) => {
    const history = Array.from({ length: steps }, () => ({ at: AT, from: 'Offer', to: 'Offer', by: 'IEC', note: 'a'.repeat(500) }))
    return sections(person({}, { applications: [{ course: 'MSc Data', answers: {}, history }], messages: { total: 150, newest } })).find((s) => s.title === 'Messages')!.rows.length
  }
  expect(shown(0)).toBe(150)
  expect(shown(200)).toBeGreaterThan(50)
  expect(shown(200)).toBeLessThan(110)
  expect(shown(1000)).toBe(1)
})

it('gives the PDF process none of our settings or keys', async () => {
  await exportPdf(person())
  expect(Object.keys(started.at(-1)!.env!).sort()).toEqual(['LD_LIBRARY_PATH', 'NODE_ENV'])
})

// Which letters look right is checked by eye (RUNBOOK.md); this proves each script found its own font, not a box.
it('uses a shipped font for each script', async () => {
  const pdf = async (name: string) => (await exportPdf(person({ name }))).toString('latin1')
  expect(await pdf('Zoë Nguyễn Анна')).not.toMatch(/NotoSans(Bengali|Devanagari|Arabic|SC)/)
  for (const [name, font] of [['মোহাম্মদ', 'Bengali'], ['श्रीकृष्ण', 'Devanagari'], ['محمد عبد الله', 'Arabic'], ['王小明 歐陽龘', 'SC']]) {
    expect(await pdf(name), font).toContain(`NotoSans${font}-Regular`)
  }
})

it('lists the quote requests and sign-ups after the messages, newest few on paper, and says when it cut', () => {
  const quote = { id: 'q', companyName: 'Example Ltd', contactName: 'Sam', email: 'a@test.invalid', teamSize: 5, topic: 'Other', topicOther: null, message: 'Hello', status: 'new', pillar: '4', actedOn: null, createdAt: AT }
  const all = sections(person({}, { quoteRequests: { total: 40, newest: Array.from({ length: 12 }, () => quote) }, signups: [{ id: 's', email: 'a@test.invalid', pillar: '5', isAdult: true, marketingConsent: true, confirmedAt: null, createdAt: AT }] }))
  const quotes = all.find((s) => s.title === 'Quote requests you sent')!
  expect(all.map((s) => s.title).slice(4, 8)).toEqual(['Messages', 'Documents you uploaded or IEC added (names only)', 'Quote requests you sent', 'News sign-ups'])
  expect(quotes.rows).toHaveLength(PDF_QUOTES)
  expect(quotes.note).toBe(`The newest ${PDF_QUOTES} of 40. The JSON file lists more.`)
  expect(quotes.rows[0].at(-1)).toBe('Hello') // the message is in the wide, last column
  expect(all.find((s) => s.title === 'News sign-ups')!.rows).toEqual([[expect.any(String), 'List 5', 'Not given', 'Yes']])
})

it('lists the companies only for a company person, so a student file does not grow', () => {
  expect(sections(person()).map((s) => s.title)).not.toContain('Companies')
  const all = sections(person({}, { companies: [{ company: 'Example <b>Ltd</b>', role: 'company_admin', since: AT }] }))
  const at = all.findIndex((s) => s.title === 'Companies')
  expect(all[at - 1].title).toBe('Messages') // step 4 of doc 07 7.2, like the messages
  expect(all[at].rows).toEqual([['Example <b>Ltd</b>', expect.stringMatching(/company admin/i), expect.any(String)]])
  // Both, in the order of doc 07 7.2: the companies (step 4), then the papers (step 6), then the quotes (step 7).
  const both = sections(person({}, { companies: [{ company: 'C', role: 'company_admin', since: AT }], documents: [{ name: 'F.pdf', kind: 'cv', check: 'clean', applicationId: null, uploadedBy: 'you', uploadedAt: AT }] }))
  expect(both.map((s) => s.title).slice(4, 8)).toEqual(['Messages', 'Companies', 'Documents you uploaded or IEC added (names only)', 'Quote requests you sent'])
})

it('lists the newest file names after the messages, and points to the JSON file for the rest', () => {
  const file = (i: number) => ({ name: `File ${i} <b>.pdf`, kind: 'cv', check: i ? 'clean' : 'infected', applicationId: null, uploadedBy: i % 2 ? 'IEC' : 'you', uploadedAt: AT })
  const few = sections(person({}, { documents: [file(0), file(1)] })).find((s) => s.title.startsWith('Documents'))!
  expect(few.rows).toEqual([[expect.any(String), 'Cv', 'You', 'Infected', 'File 0 <b>.pdf'], [expect.any(String), 'Cv', 'IEC', 'Clean', 'File 1 <b>.pdf']])
  expect(few.note).toBeUndefined()
  const many = sections(person({}, { documents: Array.from({ length: 100 }, (_, i) => file(i)) })).find((s) => s.title.startsWith('Documents'))!
  expect(many.rows).toHaveLength(PDF_FILES)
  expect(many.note).toBe(`The newest ${PDF_FILES} of 100. The JSON file lists all.`)
})

it('the staff file: short records and invitations only when there are some, few beside an account, all without one', () => {
  const newest = Array.from({ length: PDF_CASES + 2 }, (_, i) => ({ id: `${i}`, studentName: 'Test Student', studentEmail: 's@test.invalid', university: 'Uni', course: 'MSc Data', campus: 'Dublin', intakeMonth: 9, intakeYear: 2027, sentAt: AT, closedAt: null, outcome: 'withdrawn' }))
  const more = { caseRecords: { total: newest.length, newest }, companyInvites: [{ company: 'Co Ltd', role: 'company_admin', since: AT }] }
  const beside = sections(person({}, more)).slice(-2)
  expect(beside.map((s) => [s.title, s.rows.length])).toEqual([['Short records of applications from a deleted account', PDF_CASES], ['Invitations to a company, not used', 1]])
  expect(beside[0].note).toBe(`The newest ${PDF_CASES} of ${newest.length}. The JSON file lists more.`)
  expect(beside[0].rows[0].slice(1)).toEqual(['Not given', 'Withdrawn', 'Test Student, s@test.invalid\nUni: MSc Data, Dublin, 9/2027'])
  const alone = sections({ ...person({}, more), account: null } as unknown as PersonExport)
  expect(alone.map((s) => [s.title, s.rows.length])).toEqual([['Short records of applications from a deleted account', newest.length], ['Invitations to a company, not used', 1]]) // no empty lists
  expect(alone[0].note).toBeUndefined()
  expect(sections(person({}, { caseRecords: { total: 0, newest: [] }, companyInvites: [] })).map((s) => s.title)).toEqual(sections(person()).map((s) => s.title))
})
