import type { Payload } from 'payload'
import { expect, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { api } from './accounts.helpers'
import { op, publish } from './facts.helpers'
import { newStaff } from './helpers'
import { Browser } from './http'

// Every question answered, as openapi.json shows it.
export const ANSWERS = {
  nationality: 'Example',
  qualification: 'BSc Example',
  qualificationGrade: '2.1',
  qualificationYear: 2024,
  englishTest: 'taken',
  englishTestName: 'Example Test',
  englishTestScore: '7.0',
  workExperience: 'None',
  studyGaps: 'None',
  payment: 'family',
}

// Another intake of one course for each call, so many tests do not leave thousands of partners behind: the page budgets
// in perf.facts.test.ts are measured over what is in the table.
let first: ReturnType<typeof publish> | undefined
let intakes = 0
export const offering = async (payload: Payload, extra: object = {}) => {
  const { course, campus } = await (first ??= publish(payload, 'offerings'))
  const n = intakes++
  const intake = { course, campus, intakeMonth: (n % 12) + 1, intakeYear: 2028 + Math.floor(n / 12) }
  return (await op(payload, 'create', 'offerings', { ...intake, feeNonEuCents: 1250000, sourceUrl: 'https://source.test.invalid/fact', checkedOn: '2026-12-01T12:00:00.000Z', _status: 'published', ...extra })).id
}

export const applicant = async (payload: Payload, more: object = {}) => {
  const s = await signedIn(payload, more)
  const get = async (path: string) => api('GET', path, undefined, { cookie: s.cookie })
  const start = async (id?: string): Promise<string> => {
    const { status, json, text } = await s.post('/applications/start', { offering: id ?? (await offering(payload)) })
    if (status !== 200) throw new Error(`start: ${status} ${text}`)
    return json.id
  }
  const answer = (id: string, answers: unknown = ANSWERS) => s.post(`/applications/${id}/answers`, { answers })
  const sent = async (id?: string) => {
    const started = await start(id)
    await answer(started)
    const { status, text } = await s.post(`/applications/${started}/send`, {})
    if (status !== 200) throw new Error(`send: ${status} ${text}`)
    return started
  }
  return { ...s, get, start, answer, sent, read: async (id: string) => (await get(`/applications/${id}`)).json }
}

// Runs `act` while another connection holds what `lock` locked or changed, and lets go once `act` waits for it.
// `meanwhile` is what that connection still does before it commits.
export const whileHeld = async <T>(payload: Payload, [lock, id]: [string, string], act: () => Promise<T>, meanwhile: [string, string][] = []): Promise<T> => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(lock, [id])
    const [{ pid }] = (await c.query('SELECT pg_backend_pid() AS pid')).rows
    const acting = act()
    await vi.waitFor(async () => expect((await payload.db.pool.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))', [pid])).rowCount).toBeGreaterThan(0), 10_000)
    for (const [text, value] of meanwhile) await c.query(text, [value])
    await c.query('COMMIT')
    return await acting
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
}

// A staff browser that passed 2-step. The file needs the next/headers fake (test/http.ts).
export const staffBrowser = async (payload: Payload, role: Parameters<typeof newStaff>[1]) => {
  const { id, email } = await newStaff(payload, role)
  const browser = new Browser()
  await browser.enrol(email)
  const change = (application: string, data: object) => browser.send('PATCH', `/applications/${application}`, data)
  return Object.assign(browser, { id, email, change })
}
