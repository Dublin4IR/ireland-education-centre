import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { keyOf, type FileKey } from '../src/documents/storage'
import { applicant, staffBrowser } from './applications.helpers'
import { open, PDF, raw, upload } from './documents.helpers'
import { breakS3, objects, seen } from './fakeS3'
import { payloadInstance } from './helpers'
import { logOf } from './images.helpers'
import { copies } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// C1 to C3 of fix round 1, through the job as the schedule runs it.
const NAME = 'Quilla Example passport.pdf'
const NONE = {}
const tag = (GuardDutyMalwareScanStatus: string) => ({ GuardDutyMalwareScanStatus })
const [CLEAN, INFECTED] = [tag('NO_THREATS_FOUND'), tag('THREATS_FOUND')]
let payload: Payload
let student: Awaited<ReturnType<typeof applicant>>
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let first: string
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  student = await applicant(payload)
  adviser = await staffBrowser(payload, 'adviser')
  first = (await upload(student, await student.start(), 'cv', NAME)).id
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
// Each test starts with nothing waiting, whatever ran before it in this database.
beforeEach(() => q(`UPDATE student_documents SET scan_status = 'rejected' WHERE scan_status = 'pending'`))
afterEach(() => breakS3())
afterAll(async () => {
  await q('DELETE FROM document_access_log WHERE student_id = $1', [student.id])
  await q('DELETE FROM student_documents WHERE student_id = $1', [student.id])
  await payload.destroy()
})

type File = { id: string; key: string; filename: string }
// Files that wait for their scan, `age` old (as Postgres reads it), with these tags. `each`: a minute older for every next one.
const files = async (count: number, age: string, tags: Record<string, string>, each = false): Promise<File[]> => {
  const ids = await copies(payload, 'student_documents', first, count, {
    scan_status: `'pending'`, scanned_at: 'NULL', filename: `gen_random_uuid() || '.pdf'`, _objectkey: 'gen_random_uuid()',
    created_at: `now() - interval '${age}'${each ? ` - n * interval '1 minute'` : ''}`,
  })
  const rows = (await q('SELECT id, prefix, _objectkey, filename FROM student_documents WHERE id = ANY($1)', [ids])) as (FileKey & { id: string; filename: string })[]
  return rows.map((row) => {
    const key = keyOf(row)
    objects.set(key, { body: PDF, type: 'application/pdf', tags, modified: new Date() })
    return { id: row.id, key, filename: row.filename }
  })
}
const file = async (age: string, tags: Record<string, string>) => (await files(1, age, tags))[0]
const state = async ({ id, key }: File) => {
  const [{ scan_status, scanned_at }] = await q('SELECT scan_status, scanned_at FROM student_documents WHERE id = $1', [id])
  expect(scanned_at === null, 'the time of the answer goes with the answer').toBe(scan_status === 'pending')
  return [scan_status, objects.has(key) ? 'kept' : 'gone']
}

// One run of the schedule: how it ended, and all that is written down about it.
const run = async () => {
  seen.length = 0
  let status = ''
  let message = ''
  let row = ''
  const lines = await logOf(payload, async () => {
    const { id } = await payload.jobs.queue({ task: 'scan-check', input: {} })
    const { jobStatus } = await payload.jobs.run()
    status = jobStatus?.[id]?.status ?? ''
    const [job] = await q('SELECT error, to_jsonb(j)::text || coalesce((SELECT jsonb_agg(l)::text FROM payload_jobs_log l WHERE l._parent_id = j.id), \'\') AS whole FROM payload_jobs j WHERE id = $1', [id])
    message = job?.error?.message ?? ''
    row = job?.whole ?? ''
  })
  return { failed: status.startsWith('error'), message, written: `${row}\n${lines.join('\n')}`, tagsRead: seen.filter((l) => l.endsWith('?tagging')) }
}
const saysNothingOf = (written: string, waiting: File[]) => {
  const secrets = [NAME, 'Quilla', student.email, process.env.DOCS_S3_BUCKET!, new URL(process.env.DOCS_S3_ENDPOINT!).host, ...waiting.flatMap((f) => [f.key, f.filename, f.key.split('/')[1]])]
  expect(secrets.filter((s) => written.includes(s))).toEqual([])
}

// D-259. With the real limits, so it takes 20 seconds: two tries of 10.
it('a storage that never answers: the job gives up after one file, not after each of three, and they wait for the next run', async () => {
  const made = [await file('1 minute', CLEAN), await file('1 minute', CLEAN), await file('1 minute', CLEAN)]
  breakS3({ when: () => true, status: -1 })
  const from = performance.now()
  const late = new Promise<null>((ok) => setTimeout(ok, 25_000, null)) // the longest wait that CLAUDE.md allows
  const ran = await Promise.race([run(), late])
  expect(ran, 'still running after 25 seconds').not.toBeNull()
  expect(performance.now() - from).toBeGreaterThan(15_000)
  expect(ran).toMatchObject({ failed: true, message: '1 could not be checked or deleted in storage (TimeoutError)' })
  expect([ran!.tagsRead.length, new Set(ran!.tagsRead).size]).toEqual([2, 1])
  saysNothingOf(ran!.written, made)
  for (const f of made) expect(await state(f)).toEqual(['pending', 'kept'])
  breakS3()
  await run()
  for (const f of made) expect(await state(f)).toEqual(['clean', 'kept'])
}, 60_000)

describe('C1 a file with no answer', () => {
  const AGES = { young: '1 minute', 'just under a day': '23 hours 59 minutes', 'just over a day': '24 hours 1 minute', 'very old': '40 days' }
  const [WAITS, REFUSED] = [['pending', 'kept'], ['rejected', 'gone']]
  it.each<[string, Record<string, string>, (day: boolean) => string[]]>([
    ['no tag', NONE, (day) => (day ? REFUSED : WAITS)],
    ['a tag of another kind only', { Project: 'iec' }, (day) => (day ? REFUSED : WAITS)],
    ['NO_THREATS_FOUND', CLEAN, () => ['clean', 'kept']],
    ['THREATS_FOUND', INFECTED, () => ['infected', 'gone']],
    ['UNSUPPORTED', tag('UNSUPPORTED'), () => REFUSED],
    ['FAILED', tag('FAILED'), () => REFUSED],
    ['ACCESS_DENIED', tag('ACCESS_DENIED'), () => REFUSED],
  ])('with %s: only a missing answer runs out, after 24 hours', async (_, tags, want) => {
    const made = Object.fromEntries(await Promise.all(Object.entries(AGES).map(async ([name, age]) => [name, await file(age, tags)] as const)))
    await run()
    for (const name of Object.keys(AGES)) expect([name, ...(await state(made[name]))]).toEqual([name, ...want(/over|very/.test(name))])
  })

  it('and no file in the storage is refused at any age, as before', async () => {
    const made = [await file('1 minute', NONE), await file('25 hours', NONE)]
    for (const { key } of made) objects.delete(key)
    await run()
    for (const f of made) expect(await state(f)).toEqual(REFUSED)
  })

  it('the student and staff see the right state, and nobody opens a file that is not clean', async () => {
    const [late, old, clean] = [await file('2 hours', NONE), await file('25 hours', NONE), await file('25 hours', CLEAN)]
    await run()
    for (const who of [student, adviser]) {
      // By id: staff see the files that other tests left here too, and those can fill a page of the newest 100.
      const { json } = await raw(who, 'GET', `/student-documents?where[id][in]=${[late, old, clean].map((f) => f.id)}&depth=0`)
      const shown = (f: File) => json.docs.find((d: { id: string }) => d.id === f.id)?.scanStatus
      expect([shown(late), shown(old), shown(clean)]).toEqual(['pending', 'rejected', 'clean'])
      expect([(await open(who, late.filename)).status, (await open(who, old.filename)).status, (await open(who, clean.filename)).status]).toEqual([403, 403, 302])
    }
  })
})

describe('C2 an error from storage on one file', () => {
  // [where it goes wrong, the request that fails, the file's tag, what comes of the file once storage is well]
  const STAGES: [string, (f: File) => string, Record<string, string>, string[]][] = [
    ['on the tag', (f) => `GET ${f.key}?tagging`, CLEAN, ['clean', 'kept']],
    ['on the first bytes', (f) => `GET ${f.key}`, CLEAN, ['clean', 'kept']],
    ['on the delete', (f) => `DELETE ${f.key}`, INFECTED, ['infected', 'gone']],
  ]
  // Before and after the broken one in the order of the run, whichever way that goes.
  const others = async () => [
    [await file('20 minutes', CLEAN), ['clean', 'kept']],
    [await file('1 minute', CLEAN), ['clean', 'kept']],
    [await file('19 minutes', INFECTED), ['infected', 'gone']],
    [await file('2 minutes', tag('FAILED')), ['rejected', 'gone']],
    [await file('25 hours', NONE), ['rejected', 'gone']],
    [await file('3 minutes', NONE), ['pending', 'kept']],
  ] as const

  it.each(STAGES)('%s: the others go on, it waits for the next run, and the run fails with a count', async (_, request, tags, after) => {
    const broken = await file('10 minutes', tags)
    const rest = await others()
    breakS3({ when: (line) => line === request(broken), status: 403 })
    const got = await run()
    for (const [f, want] of rest) expect(await state(f)).toEqual(want)
    expect(await state(broken)).toEqual(['pending', 'kept'])
    expect(got.failed).toBe(true)
    expect(got.message).toMatch(/\b1\b/)
    saysNothingOf(got.written, [broken, ...rest.map(([f]) => f)])
    breakS3()
    expect((await run()).failed, 'all is well again').toBe(false)
    expect(await state(broken)).toEqual(after)
  })

  it.each([['an answer of 500', 500], ['a cut connection', 0]])('three at once, by %s: the same, and the count is 3', async (_, status) => {
    const broken = await Promise.all(STAGES.map(async ([, request, tags]) => ({ f: await file('10 minutes', tags), request })))
    const rest = await others()
    const lines = broken.map(({ f, request }) => request(f))
    breakS3({ when: (line) => lines.includes(line), status })
    const got = await run()
    for (const [f, want] of rest) expect(await state(f)).toEqual(want)
    for (const { f } of broken) expect(await state(f)).toEqual(['pending', 'kept'])
    expect(got.failed).toBe(true)
    expect(got.message).toMatch(/\b3\b/)
    saysNothingOf(got.written, [...broken.map(({ f }) => f), ...rest.map(([f]) => f)])
  })

  it('an error is not "no answer": after 24 hours too the file waits, with its object, and is judged when storage is well', async () => {
    const cases = [
      ...STAGES.map(([what, request, tags, after]) => ({ what, request, tags, after })),
      { what: 'on the tag, and there is none', request: STAGES[0][1], tags: NONE, after: ['rejected', 'gone'] },
      { what: 'on the delete of one without an answer', request: STAGES[2][1], tags: NONE, after: ['rejected', 'gone'] },
    ]
    const made = await Promise.all(cases.map(async (c) => ({ ...c, f: await file('30 hours', c.tags) })))
    const lines = made.map(({ f, request }) => request(f))
    breakS3({ when: (line) => lines.includes(line), status: 403 })
    for (let round = 0; round < 2; round++) {
      const got = await run()
      expect(got.failed).toBe(true)
      saysNothingOf(got.written, made.map(({ f }) => f))
      for (const { what, f } of made) expect([what, ...(await state(f))]).toEqual([what, 'pending', 'kept'])
    }
    breakS3()
    await run()
    for (const { what, f, after } of made) expect([what, ...(await state(f))]).toEqual([what, ...after])
  })
})

describe('C3 many files that wait', () => {
  it('100 late ones do not hold up a new one, a run reads 100 at most, and it still fails', async () => {
    const late = await files(100, '31 minutes', NONE, true)
    const fresh = await file('1 minute', CLEAN)
    const got = await run()
    expect(await state(fresh)).toEqual(['clean', 'kept'])
    expect(got.tagsRead).toHaveLength(100)
    expect(got.failed).toBe(true)
    saysNothingOf(got.written, [...late, fresh])
  })

  it('new ones first, then late ones up to 100', async () => {
    const late = await files(60, '31 minutes', NONE, true)
    const fresh = await files(60, '1 second', NONE)
    const { tagsRead } = await run()
    const read = (some: File[]) => some.filter((f) => tagsRead.includes(`GET ${f.key}?tagging`)).length
    expect([read(fresh), read(late), tagsRead.length]).toEqual([60, 40, 100])
  })

  it('the run also fails for a late one that 100 new ones keep it from reading', async () => {
    const late = await file('31 minutes', NONE)
    await files(100, '1 second', NONE)
    const got = await run()
    expect(got.tagsRead).not.toContain(`GET ${late.key}?tagging`)
    expect(got.failed).toBe(true)
    expect(got.message).toMatch(/\b1\b/)
  })

  it('a late one that gets its answer is still judged, also the last of 100', async () => {
    const late = await files(100, '31 minutes', NONE, true)
    for (const f of [late[0], late[99]]) objects.get(f.key)!.tags = CLEAN
    await run()
    for (const f of [late[0], late[99]]) expect(await state(f)).toEqual(['clean', 'kept'])
  })

  it('the run fails for one late file and not for a new one', async () => {
    const fresh = await file('29 minutes', NONE)
    expect((await run()).failed).toBe(false)
    const late = await file('31 minutes', NONE)
    expect((await run()).failed).toBe(true)
    expect([await state(fresh), await state(late)]).toEqual([['pending', 'kept'], ['pending', 'kept']])
  })
})
