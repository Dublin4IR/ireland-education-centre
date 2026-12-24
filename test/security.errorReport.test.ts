import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { report } from '../src/errorReport'
import { logger } from '../src/logger'
import { clearReports, raw, reports, stopFakeSentry, useFakeSentry } from './fakeSentry'

beforeAll(useFakeSentry)
beforeEach(clearReports)
afterAll(stopFakeSentry)

const PERSON = 'mary.murphy@example.com'
const hidden = 'Text kept out: see the Vercel logs at this time'

// Each holds a person's words in a place that an error can carry.
const cases: [string, () => unknown][] = [
  ['its text', () => new Error(`no account for ${PERSON}`)],
  ['text made to look like one of the safe ones', () => new TypeError(`Cannot read properties of undefined (reading '${PERSON}')`)],
  ['text with a safe line in it', () => new Error(`fetch failed\n${PERSON}`)],
  ['text made to look like a stack line', () => new Error(`x\n    at ${PERSON} (/home/${PERSON}:1:1)`)],
  ['its name and code', () => Object.assign(new Error('x'), { name: PERSON, code: PERSON })],
  ['a failed query', () => Object.assign(new Error(`Failed query: select 1\nparams: ${PERSON}`, { cause: Object.assign(new Error(`Key (email)=(${PERSON})`), { code: '23505', detail: PERSON }) }), { params: [PERSON] })],
  ['JSON that is not JSON', () => { try { JSON.parse(`${PERSON} is here`) } catch (error) { return error } }],
  ['a sentence that ends like a safe one', () => new TypeError('Mary Murphy is not defined')],
  ['a file name', () => Object.assign(new Error(`ENOENT: no such file, open '/tmp/${PERSON}.pdf'`), { code: 'ENOENT', path: `/tmp/${PERSON}.pdf` })],
  ['something thrown that is no error', () => ({ email: PERSON })],
]
it.each(cases)('keeps out %s', async (what, make) => {
  await report(make(), { where: what })!()
  expect(reports).toHaveLength(1)
  expect(raw.join()).not.toMatch(/mary|murphy/i)
})

const hook = logger.options.hooks.logMethod
const args = (line: unknown) => [[line] as never, vi.fn() as never, 50] as const
const log = (line: unknown) => hook.call({} as never, ...args(line))

it('sends the words of our own lines, and only the place of a library line', async () => {
  log({ msg: 'work after the answer failed', kind: 'TimeoutError' })
  log(`File ${PERSON}.pdf for collection media is missing on the disk`)
  log({ msg: `Error sending to ${PERSON}`, err: new Error(PERSON) })
  await vi.waitFor(() => expect(reports).toHaveLength(3))
  const values = reports.map((r) => r.exception.values[0].value)
  expect(values.sort()).toEqual([hidden, hidden, 'work after the answer failed: TimeoutError'].sort())
  expect(raw.join()).not.toMatch(/mary|murphy/i)
})

it('names the place that logs, so two lines are two reports, and a strange value breaks nothing', async () => {
  hook.call({} as never, ...args('one line')) // not through `log`, which is one place
  hook.call({} as never, ...args('another line'))
  log({ err: Object.assign(new Error('x'), { code: Object.create(null) }) }) // cannot be made into text
  await vi.waitFor(() => expect(reports).toHaveLength(2))
  const places = reports.map((r) => r.exception.values[0].stacktrace!.frames.at(-1)!)
  expect(places.every((f) => f.filename === 'test/security.errorReport.test.ts')).toBe(true)
  expect(new Set(reports.map((r) => r.fingerprint[2])).size).toBe(2)
})

it('a flood of the same error sends one report', async () => {
  const flood = () => report(new Error(`${Math.random()}`), { where: 'flood' })
  const sends = Array.from({ length: 5000 }, flood).filter((send) => send !== null)
  expect(sends).toHaveLength(1)
})

it('text made to look like places in the code is one error, shown at its real place', async () => {
  const forged = (i: number) => report(new Error(`Failed query: select 1\nparams: \u0000\n    at mary (/src/${i}.ts:${i}:1)\n    at /src/murphy${i}.ts:1:1`), { where: 'forged' })
  const sends = Array.from({ length: 1000 }, (_, i) => forged(i)).filter((send) => send !== null)
  expect(sends).toHaveLength(1)
  await sends[0]()
  expect(reports[0].exception.values[0].stacktrace!.frames.at(-1)!.filename).toBe('test/security.errorReport.test.ts')
  expect(raw.join()).not.toMatch(/mary|murphy/i)
})
