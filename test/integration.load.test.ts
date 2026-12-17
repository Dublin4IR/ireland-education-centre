import { readFileSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { failed, loadSheet, report } from '../src/load/run'
import { readSheet } from '../src/load/sheet'
import { campusRow, count, courseRow, files, join, offeringRow, partnerRow, purge, simple, tag } from './load.helpers'
import { payloadInstance } from './helpers'

let payload: Payload
const T = tag()
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(async () => {
  await purge(payload, T, 'example-college', 'cafe-universite')
  await payload.destroy()
})
const load = (rows: Parameters<typeof files>[0], opts = {}) => loadSheet(payload, readSheet(files(rows)), opts)
const total = async (p: string) => (await Promise.all(['partners', 'campuses', 'courses', 'offerings'].map((t) => count(payload, t, p)))).join(',')

describe('data load', () => {
  it('loads the sample sheet in test/sheet (quotes, commas, line breaks, accents) as drafts', async () => {
    const read = (f: string) => readFileSync(`test/sheet/${f}`, 'utf8')
    const sheet = readSheet({
      'partners.csv': '\uFEFF' + read('partners.csv'), 'campuses.csv': read('campuses.csv'),
      'courses.csv': read('courses.csv'), 'offerings.csv': read('offerings.csv'),
    })
    expect(sheet.problems).toEqual([])
    const res = await loadSheet(payload, sheet)
    expect(failed(sheet, res)).toBe(false)
    const { docs } = await payload.find({ collection: 'courses', where: { slug: { in: ['ecologie-appliquee', 'the-quoted-diploma', 'msc-data-applied'] } }, depth: 0, draft: true })
    expect(docs.map((d) => d.title).sort()).toEqual(['MSc Data, Applied', 'The "Quoted" Diploma', 'Écologie appliquée'])
    expect(docs.every((d) => d._status === 'draft')).toBe(true)
    const campus = (await payload.find({ collection: 'campuses', where: { name: { equals: 'Cork Centre' } }, depth: 0, draft: true })).docs[0]
    expect(campus.address).toBe('Line one Line two') // a line break is one space
    const o = (await payload.find({ collection: 'offerings', where: { feeNonEuCents: { equals: 1250050 } }, depth: 0, draft: true })).docs[0]
    expect(o).toMatchObject({ feeEuCents: 900000, intakeMonth: 9, intakeYear: 2027 })
  })

  it('loads as draft by default, nothing public; publish flag publishes', async () => {
    const p = `${T} Draft College`
    const rows = simple(p, 3)
    const res = await load(rows)
    expect(res[0]).toMatchObject({ counts: { created: 1 + 1 + 3 + 3, updated: 0, unchanged: 0 } })
    expect(await total(`${T}-draft`)).toBe('1,1,3,3')
    const publicRead = await payload.find({ collection: 'partners', where: { slug: { equals: `${T}-draft-college` } }, overrideAccess: false })
    expect(publicRead.docs).toHaveLength(0)

    const again = await load(rows, { publish: true })
    expect(again[0].counts).toMatchObject({ created: 0, updated: 1 + 1 + 3 + 3 })
    const live = await payload.find({ collection: 'partners', where: { slug: { equals: `${T}-draft-college` } }, overrideAccess: false })
    expect(live.docs).toHaveLength(1)
  })

  it('running twice makes no doubles and no new versions', async () => {
    const rows = simple(`${T} Twice College`, 2)
    await load(rows)
    const versions = () => payload.db.pool.query(`SELECT (SELECT count(*) FROM _courses_v) + (SELECT count(*) FROM _offerings_v) AS n`).then((r) => r.rows[0].n)
    const before = await versions()
    const res = await load(rows)
    expect(res[0].counts).toEqual({ created: 0, updated: 0, unchanged: 6 })
    expect(await total(`${T}-twice`)).toBe('1,1,2,2')
    expect(await versions()).toBe(before)
  })

  it('an edited cell updates the row, and a new row is added', async () => {
    const p = `${T} Edit College`
    await load(simple(p, 1))
    const edited = simple(p, 2)
    edited.offerings![0][5] = '13000'
    const res = await load(edited)
    expect(res[0].counts).toEqual({ created: 2, updated: 1, unchanged: 3 })
    expect(await total(`${T}-edit`)).toBe('1,1,2,2')
  })

  it('a dry run writes nothing but still runs the rules and counts', async () => {
    const p = `${T} Dry College`
    const res = await load(simple(p, 2), { dryRun: true })
    expect(res[0].counts.created).toBe(6)
    expect(await total(`${T}-dry`)).toBe('0,0,0,0')
    expect(report(readSheet(files(simple(p))), res, { dryRun: true })).toMatch(/^DRY RUN: nothing was written\.\n(BLANK.*\n)*WOULD LOAD/)
  })

  it('a failure halfway leaves nothing of that partner, and the other partner still loads', async () => {
    const good = `${T} Good College`
    const broken = `${T} Broken College`
    const real = payload.create.bind(payload)
    const spy = vi.spyOn(payload, 'create').mockImplementation(((args: { collection: string; data: { feeNonEuCents?: number } }) =>
      args.collection === 'offerings' && args.data.feeNonEuCents === 777700 ? Promise.reject(new Error('boom')) : real(args as never)) as never)
    try {
      const b = simple(broken, 3)
      b.offerings![2][5] = '7777'
      const sheet = readSheet(files(join(b, simple(good, 2))))
      const res = await loadSheet(payload, sheet)
      expect(res.find((r) => r.partner === broken)).toMatchObject({ error: expect.stringContaining('boom') })
      expect(res.find((r) => r.partner === good)?.error).toBeUndefined()
      expect(failed(sheet, res)).toBe(true)
      expect(report(sheet, res, {})).toMatch(new RegExp(`FAILED ${broken}: offerings\\.csv row 4 \\(.*\\): boom \\(nothing of it was loaded\\)`))
    } finally {
      spy.mockRestore()
    }
    expect(await total(`${T}-broken`)).toBe('0,0,0,0')
    expect(await total(`${T}-good`)).toBe('1,1,2,2')
    const vs = await payload.db.pool.query(`SELECT count(*) FROM _partners_v WHERE version_slug LIKE $1`, [`${T}-broken%`])
    expect(vs.rows[0].count).toBe('0')
  })

  it('hostile cells load nothing of their partner and are named in the report', async () => {
    const p = `${T} Hostile College`
    const rows = simple(p, 1)
    rows.campuses![0][2] = '=cmd|calc'
    rows.courses![0][6] = 'javascript:alert(1)'
    const sheet = readSheet(files(rows))
    const res = await loadSheet(payload, sheet)
    expect(res).toEqual([])
    expect(await total(`${T}-hostile`)).toBe('0,0,0,0')
    const text = report(sheet, res, {})
    expect(text).toContain('PROBLEM campuses.csv row 2 column "city"')
    expect(text).toContain('PROBLEM courses.csv row 2 column "official course URL"')
    expect(text).toContain(`SKIPPED ${p}`)
  })

  it('same course title at two partners loads as two courses', async () => {
    const a = `${T} Alpha`
    const b = `${T} Beta`
    const rows = join(
      { partners: [partnerRow(a), partnerRow(b)], campuses: [campusRow(a), campusRow(b)], courses: [courseRow(a, 'Same'), courseRow(b, 'Same')], offerings: [offeringRow(a, 'Same'), offeringRow(b, 'Same')] },
    )
    await load(rows)
    expect(await total(`${T}-alpha`)).toBe('1,1,1,1')
    expect(await total(`${T}-beta`)).toBe('1,1,1,1')
  })
})

const idle = async () =>
  Number((await payload.db.pool.query(`SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'`)).rows[0].count)
const one = async (collection: 'partners' | 'courses' | 'offerings' | 'campuses', where: object) =>
  (await payload.find({ collection, where, depth: 0, draft: true, limit: 1 } as never)).docs[0] as unknown as Record<string, unknown>

describe('data load, second round', () => {
  it('leaves no transaction open after a dry run, a write or a failure', async () => {
    const p = `${T} Open College`
    await load(simple(p, 1), { dryRun: true })
    expect(await idle()).toBe(0)
    await load(simple(p, 1))
    expect(await idle()).toBe(0)
    const spy = vi.spyOn(payload, 'create').mockRejectedValue(new Error('boom') as never)
    await load(simple(`${T} Open Two`, 1))
    spy.mockRestore()
    expect(await idle()).toBe(0)
  })

  it('a rerun without publish never changes what the public reads of a published partner', async () => {
    const p = `${T} Public College`
    const rows = simple(p, 2)
    await load(rows, { publish: true })
    const read = async () =>
      JSON.stringify(
        await Promise.all(
          (['partners', 'campuses', 'courses', 'offerings'] as const).map((collection) =>
            payload.find({ collection, where: collection === 'partners' ? { slug: { like: `${T}-public` } } : {}, overrideAccess: false, depth: 1, limit: 500, sort: 'id' } as never).then((r) => (r.docs as { id: string }[]).filter((d) => JSON.stringify(d).includes(T.toLowerCase()) || JSON.stringify(d).includes(T))),
          ),
        ),
      )
    const before = await read()
    expect(before).toContain('Public College')
    const edited = simple(p, 2)
    edited.partners![0][1] = 'https://changed.test.invalid'
    edited.campuses![0][2] = 'Cork'
    edited.courses![0][4] = '5 years'
    edited.offerings![0][5] = '99999'
    const res = await load(edited)
    expect(res[0].counts.updated).toBe(4)
    expect(await read()).toBe(before)
    await load(edited, { publish: true })
    expect(await read()).not.toBe(before)
  })

  it('a blank cell never clears a stored value, and the report says it was kept', async () => {
    const p = `${T} Keep College`
    const rows = simple(p, 1)
    await load(rows)
    const blank = simple(p, 1)
    blank.courses![0][3] = ''
    const sheet = readSheet(files(blank))
    const res = await loadSheet(payload, sheet)
    expect(res[0].counts).toEqual({ created: 0, updated: 0, unchanged: 4 })
    expect((await one('courses', { slug: { equals: 'course-0' }, partner: { equals: (await one('partners', { slug: { equals: `${T}-keep-college` } })).id } })).subject).toBe('Data')
    const out = report(sheet, res, {})
    expect(out).toMatch(/KEPT courses\.csv row 2 \(Course 0\): subject is blank in the sheet, stored value "Data" kept/)
    expect(out).toMatch(/BLANK courses\.csv row 2 column "subject"/)
  })

  it('names each row and field it would change with old and new value, in a dry run too', async () => {
    const p = `${T} Diff College`
    await load(simple(p, 1))
    const edited = simple(p, 1)
    edited.courses![0][4] = '2 years'
    edited.offerings![0][5] = '13000'
    const sheet = readSheet(files(edited))
    for (const dryRun of [true, false]) {
      const res = await loadSheet(payload, sheet, { dryRun })
      const out = report(sheet, res, { dryRun })
      expect(out).toContain('CHANGE courses.csv row 2 (Course 0): duration "1 year" -> "2 years"')
      expect(out).toContain('CHANGE offerings.csv row 2 (Course 0 at Main 2027-09): feeNonEuCents "1250000" -> "1300000"')
    }
  })

  it('with publish, names every record whose pending draft goes live, also a staff edit', async () => {
    const p = `${T} Live College`
    await load(simple(p, 1), { publish: true })
    const partner = await one('partners', { slug: { equals: `${T}-live-college` } })
    await payload.update({ collection: 'partners', id: partner.id as string, data: { website: 'https://staff.test.invalid' }, draft: true, depth: 0, overrideAccess: true } as never)
    const sheet = readSheet(files(simple(p, 1)), { publish: true })
    const res = await loadSheet(payload, sheet, { publish: true, dryRun: true })
    const out = report(sheet, res, { publish: true, dryRun: true })
    expect(out).toContain(`GOES LIVE partners.csv row 2 (${p}): its pending unpublished draft will be published`)
    expect(out).not.toContain('GOES LIVE courses.csv')
    expect(out).toContain('CHANGE partners.csv row 2')
  })

  it('a problem that cannot be tied to one partner loads nothing at all', async () => {
    const rows = join(simple(`${T} Fine College`, 1), simple(`${T} Other One`, 1))
    rows.courses = [...rows.courses!, courseRow('', 'Orphan')]
    const sheet = readSheet(files(rows))
    expect(await loadSheet(payload, sheet)).toEqual([])
    expect(await total(`${T}-fine`)).toBe('0,0,0,0')
    expect(report(sheet, [], {})).toMatch(/NOTHING WAS LOADED/)
    expect(report(sheet, [], {})).not.toMatch(/Loaded as/)
  })

  it('a database failure names the row and prints no SQL or values', async () => {
    const raw = 'Failed query: insert into "courses" params: SECRETVALUE'
    for (const [error, shown] of [
      [Object.assign(new Error(raw), { cause: { message: 'duplicate key value violates unique constraint "x"' } }), 'duplicate key value'],
      [new Error(raw), 'database error'],
    ] as const) {
      const spy = vi.spyOn(payload, 'create').mockImplementation(((args: { collection: string }) =>
        args.collection === 'courses' ? Promise.reject(error) : Promise.resolve({ id: crypto.randomUUID() })) as never)
      let out: string
      try {
        const sheet = readSheet(files(simple(`${T} Sql College`, 1)))
        out = report(sheet, await loadSheet(payload, sheet), {})
      } finally {
        spy.mockRestore()
      }
      expect(out).toContain('FAILED')
      expect(out).toContain('courses.csv row 2')
      expect(out).toContain(shown)
      expect(out).not.toMatch(/Failed query|SECRETVALUE|insert into/)
    }
  })

  it('does not say "Loaded as draft" when a partner failed or was skipped', async () => {
    const rows = simple(`${T} Skip College`, 1)
    rows.partners![0][1] = 'javascript:x'
    const sheet = readSheet(files(rows))
    const out = report(sheet, await loadSheet(payload, sheet), {})
    expect(out).toContain(`SKIPPED ${T} Skip College`)
    expect(out).toMatch(/Nothing was loaded/)
    expect(out).not.toMatch(/Loaded as/)
  })

  it('prints long values whole, so two links that differ only at the end look different', async () => {
    const p = `${T} Long College`
    const base = `https://long.test.invalid/${'a'.repeat(150)}`
    const rows = simple(p, 1)
    rows.courses![0][6] = `${base}-one`
    await load(rows)
    rows.courses![0][6] = `${base}-two`
    const sheet = readSheet(files(rows))
    const out = report(sheet, await loadSheet(payload, sheet, { dryRun: true }), { dryRun: true })
    expect(out).toContain(`officialUrl "${base}-one" -> "${base}-two"`)
  })

  it('a load raises the site version once it commits; a dry run and a failed partner do not', async () => {
    const version = async () => Number((await payload.db.pool.query('SELECT n FROM site_version WHERE id = 1')).rows[0].n)
    const rows = simple(`${T} Version College`, 1)
    const v0 = await version()
    await load(rows, { dryRun: true })
    expect(await version()).toBe(v0)
    const spy = vi.spyOn(payload, 'create').mockRejectedValue(new Error('boom') as never)
    await load(rows)
    spy.mockRestore()
    expect(await version()).toBe(v0)
    await load(rows)
    expect(await version()).toBeGreaterThan(v0)
    const v1 = await version()
    await load(rows) // nothing changed: nothing written
    expect(await version()).toBe(v1)
  })
})
