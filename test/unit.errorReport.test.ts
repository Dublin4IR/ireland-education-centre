import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { report } from '../src/errorReport'
import { clearReports, reports, sentryAnswers, stopFakeSentry, useFakeSentry } from './fakeSentry'

beforeAll(useFakeSentry)
beforeEach(clearReports)
afterAll(stopFakeSentry)
afterEach(() => vi.restoreAllMocks())

const value = () => reports.at(-1)!.exception.values[0]

it('sends the kind, the place and the page, and gives Sentry the oldest frame first', async () => {
  await report(new TypeError("Cannot read properties of undefined (reading 'title')"), { where: 'render /courses/[partner]', digest: '1520951531' })!()
  const [event] = reports
  expect(event).toMatchObject({ transaction: 'render /courses/[partner]', tags: { digest: '1520951531' }, environment: 'local' })
  expect(event.event_id).toMatch(/^[0-9a-f]{32}$/)
  expect(value()).toMatchObject({ type: 'TypeError', value: "Cannot read properties of undefined (reading 'title')" })
  expect(value().stacktrace!.frames.at(-1)!.filename).toBe('test/unit.errorReport.test.ts')
})

it('gives a failed query its code and table, and a lost connection its reason', async () => {
  const cause = Object.assign(new Error('duplicate key'), { code: '23505', table: 'accounts', constraint: 'accounts_email_idx' })
  await report(new Error('Failed query', { cause }))!()
  expect(value().value).toMatch(/\(23505 accounts accounts_email_idx\)$/)
  await report(new Error('Failed query', { cause: new Error('timeout exceeded when trying to connect') }))!()
  expect(value().value).toBe('timeout exceeded when trying to connect')
})

it('sends nothing without a DSN, nor for a mistake of the caller', () => {
  expect(report(Object.assign(new Error('wrong password'), { status: 401 }))).toBeNull()
  expect(report(Object.assign(new Error('ours'), { status: 500 }))).not.toBeNull()
  vi.stubEnv('SENTRY_DSN', '')
  expect(report(new Error('no dsn'))).toBeNull()
  vi.unstubAllEnvs()
})

it('reports the same error once an hour, and another one at once', () => {
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  const same = (where = 'render /courses') => report(new RangeError('again'), { where })
  expect([same(), same(), same('render /visa')].map(Boolean)).toEqual([true, false, false]) // the page does not matter
  expect(['job a', 'job a', 'job b'].map((job) => Boolean(same(job)))).toEqual([true, false, true]) // the job does
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000 + 60 * 60 * 1000)
  expect(same()).not.toBeNull()
})

it('never throws: anything thrown, a refusal, a wrong DSN', async () => {
  const lines = vi.spyOn(console, 'error').mockImplementation(() => undefined)
  for (const thrown of ['text', null, undefined, 7, {}]) await report(thrown, { where: `thrown ${String(thrown)}` })!()
  expect(reports).toHaveLength(5)
  sentryAnswers(429)
  await report(new Error('x'), { where: 'refused' })!()
  vi.stubEnv('SENTRY_DSN', 'not an address')
  await report(new Error('x'), { where: 'wrong DSN' })!()
  vi.unstubAllEnvs()
  expect(lines.mock.calls.flat()).toEqual(['error report: Sentry answered 429', 'error report: not sent (TypeError)'])
})

it('takes no place from a text that was changed after the error was made, as nothing tells the two apart', async () => {
  const changed = new Error('x\n    at f (/src/forged.ts:1:1)')
  expect(changed.stack).toContain('forged') // written on the first read, with the text of that moment
  changed.message = 'another text'
  await report(changed, { where: 'changed text' })!()
  expect(value().stacktrace).toBeUndefined()
})

// Last in this file: it moves the clock on, and fills the hour.
it('sends 60 reports an hour at most, and again in the next hour', () => {
  const clock = vi.spyOn(Date, 'now')
  const sent = () => Array.from({ length: 200 }, (_, i) => report(Object.assign(new Error('x'), { code: `E${i}` }))).filter(Boolean).length
  clock.mockReturnValue(2_000_000_000_000)
  expect([sent(), sent()]).toEqual([60, 0])
  clock.mockReturnValue(2_000_000_000_000 + 60 * 60 * 1000)
  expect(sent()).toBe(60)
})
