import type { ExecFileOptions } from 'node:child_process'
import { expect, it, vi } from 'vitest'
import { exportPdf, PDF_SIGN_INS, sections } from '../src/accounts/exportPdf'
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
    sessions: [],
    signIns: { total: 0, newest: [] },
    ...more,
  }) as unknown as PersonExport

it('writes values for people: Irish time, yes or no, and "Not given"', () => {
  const [{ rows }] = sections(person())
  expect(rows.map((r) => r[0])).toEqual(['Name', 'Date of birth', 'Phone', 'Marketing consent', 'Last signin at'])
  expect(rows.map((r) => r[1]).slice(0, 4)).toEqual(['Test Student', '2000-01-31', 'Not given', 'No'])
  expect(rows[4][1]).toMatch(/1 July 2026.*12:30/) // summer time
})

it('leaves what the student typed as it is, even when it looks like a time', () => {
  const [{ rows }] = sections(person({ name: AT, country: '2026-99-99T99Z' }))
  expect([rows[0][1], rows[5][1]]).toEqual([AT, '2026-99-99T99Z'])
})

it('says so when a saved item has left the site, and when sign-ins are cut', () => {
  const newest = Array.from({ length: PDF_SIGN_INS + 1 }, () => ({ at: AT, success: true }))
  const all = sections(person({}, { savedItems: [{ kind: 'course', id: null, title: null, savedAt: AT }], signIns: { total: 5000, newest } }))
  expect(all[1].rows[0].slice(0, 2)).toEqual(['Course', 'No longer offered'])
  expect(all.map((s) => s.title)).toEqual(['Your account', 'Saved courses and scholarships', 'Applications', 'Sessions', 'Sign-ins'])
  expect(all[4].rows).toHaveLength(PDF_SIGN_INS)
  expect(all[4].note).toContain('100 of 5000')
})

it('prints each application with every question, its steps and the notes', () => {
  const history = [{ at: AT, from: 'Sent to IEC', to: 'Offer', by: 'IEC', note: 'A note' }]
  const answers = { englishTest: 'not_yet', payment: 'self', studyGaps: AT }
  const all = sections(person({}, { applications: [{ id: 'x', course: 'MSc Data', status: 'Offer', sentAt: AT, closedAt: null, answers, history }] }))
  const [facts, steps] = all.slice(2)
  expect([facts.title, steps.title]).toEqual(['Application 1: MSc Data', 'Application 1: history'])
  const value = Object.fromEntries(facts.rows)
  expect(value).toMatchObject({ Course: 'MSc Data', 'Closed at': 'Not given', 'English test': 'Not yet', 'How they will pay': 'Self', 'Study gaps': AT, Nationality: 'Not given' })
  expect(value['Sent at']).toMatch(/1 July 2026/)
  expect(steps.rows[0].slice(1)).toEqual(['Sent to IEC', 'Offer', 'IEC', 'A note'])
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
