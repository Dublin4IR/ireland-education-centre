import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMail, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { admin, makeRow, op, publish } from './facts.helpers'
import { newStaff, payloadInstance, withEmptySettings } from './helpers'
import type { Browser } from './http'
import { logOf } from './images.helpers'
import { newSlot, students } from './portal.helpers'
import { deletePerson } from '../src/accounts/deletePerson'
import { bookSlot, releaseSlots } from '../src/consultations/slots'

// The attacks on fix round 6. Each test asks for what should be.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
let editor: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  ;[boss, editor] = [await staffBrowser(payload, 'admin'), await staffBrowser(payload, 'editor')]
})
afterAll(() => payload.destroy())
beforeEach(() => void (waiting.length = 0))

// Until so many connections wait for another one.
const blocked = (n: number) =>
  vi.waitFor(async () => expect((await q(payload, 'SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0')).length).toBeGreaterThanOrEqual(n), 5_000)
const publishedVersions = async (table: string, id: string) =>
  (await q(payload, `SELECT count(*)::int AS n FROM _${table}_v WHERE parent_id = $1 AND version__status = 'published'`, [id]))[0].n as number
const asEditor = (path: string, data: object, who: Browser = editor) => who.send('PATCH', path, data)

describe('a published version in the history is never written over', () => {
  it('an Editor unpublishes with Payload\'s own option `unpublishAllLocales`: the published version stays, and the Admin still cannot delete the page', async () => {
    const { id } = await publish(payload, 'guide-pages', { title: 'As it was on the site' })
    expect((await asEditor(`/guide-pages/${id}?unpublishAllLocales=true`, { _status: 'draft', title: 'Something else' })).status).toBe(200)
    const titles = (await q(payload, 'SELECT version_title AS title, version__status AS status FROM _guide_pages_v WHERE parent_id = $1 ORDER BY created_at', [id]))
    const { status } = await boss.send('DELETE', `/guide-pages/${id}`)
    expect({ first: titles[0], deleted: status }).toEqual({ first: { title: 'As it was on the site', status: 'published' }, deleted: 409 })
  })

  it('the same option in one request on many courses', async () => {
    const ids = (await Promise.all([1, 2, 3].map(() => publish(payload, 'courses')))).map((r) => r.id)
    const query = ids.map((id, n) => `where[id][in][${n}]=${id}`).join('&')
    expect((await asEditor(`/courses?unpublishAllLocales=true&${query}`, { _status: 'draft' })).status).toBe(200)
    expect(await Promise.all(ids.map((id) => publishedVersions('courses', id)))).toEqual([1, 1, 1])
  })

  it('`autosave`: a draft saved with it does not replace the version that was published with it', async () => {
    const { id } = await op(payload, 'create', 'guide-pages', await makeRow(payload, 'guide-pages'), { draft: true })
    expect((await asEditor(`/guide-pages/${id}?autosave=true`, { _status: 'published', title: 'As it was on the site' })).status).toBe(200)
    expect(await publishedVersions('guide_pages', id)).toBe(1)
    expect((await asEditor(`/guide-pages/${id}?autosave=true&draft=true`, { title: 'Something else' })).status).toBe(200)
    expect(await publishedVersions('guide_pages', id)).toBe(1)
  })

  it('an id in the data of a save moves no row away from its history', async () => {
    const { id } = await publish(payload, 'guide-pages')
    await asEditor(`/guide-pages/${id}`, { id: crypto.randomUUID(), title: 'x', _status: 'published' })
    expect(await q(payload, 'SELECT 1 FROM guide_pages WHERE id = $1', [id])).toHaveLength(1)
    expect(await publishedVersions('guide_pages', id)).toBeGreaterThan(0)
  })

  it('the company details in the footer: the first version is still there after 100 more saves', async () => {
    await withEmptySettings(payload, async (req) => {
      const save = (companyName: string) => payload.updateGlobal({ slug: 'site-settings', data: { companyName }, req })
      await save('First')
      for (let n = 0; n < 100; n++) await save(`Name ${n}`)
      const { totalDocs } = await payload.countGlobalVersions({ global: 'site-settings', where: { 'version.companyName': { equals: 'First' } }, req })
      expect(totalDocs).toBe(1)
    })
  }, 60_000)
})

describe('a row that others point at', () => {
  it('a college that was never on the site is deleted while a colleague publishes a scholarship of it: the scholarship does not lose its college', async () => {
    const college = await op(payload, 'create', 'partners', await makeRow(payload, 'partners'), { draft: true })
    const req = await createLocalReq({}, payload)
    req.transactionID = (await payload.db.beginTransaction())!
    const { id } = await op(payload, 'create', 'scholarships', { title: 'S', giver: 'partner', partner: college.id, sourceUrl: 'https://source.test.invalid/f', checkedOn: '2026-12-01T12:00:00.000Z', _status: 'published' }, { req } as never)
    const deleting = op(payload, 'delete', 'partners', {}, { id: college.id, user: admin(), overrideAccess: false }).then(() => 'deleted', (e: Error) => e.message)
    await blocked(1)
    await payload.db.commitTransaction(req.transactionID)
    const answer = await deleting
    const [now] = await q(payload, 'SELECT partner_id FROM scholarships WHERE id = $1', [id])
    const seen = await payload.find({ collection: 'scholarships', where: { id: { equals: id } }, overrideAccess: false })
    expect({ answer, partner: now.partner_id, onTheSite: seen.totalDocs }).toEqual({ answer: expect.stringContaining('Still used by scholarships'), partner: college.id, onTheSite: 0 })
  })
})

describe('two at the same moment do not wait for each other for ever', () => {
  // The student had a time that IEC withdrew and booked a later one with the same Adviser.
  const twoTimes = async () => {
    const [person, [s]] = [await newStaff(payload, 'adviser'), await students(payload, 1)]
    const two = [await newSlot(payload, person.id, `now() + interval '1 day'`, s.id), await newSlot(payload, person.id, `now() + interval '2 days'`, s.id)].sort()
    await q(payload, 'UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [two[0]]) // the one that a switch-off locks first
    return { person, s, withdrawn: two[0], booked: two[1] }
  }

  it('a student deletes their account while their Adviser is switched off', async () => {
    fakeMail(payload)
    const { person, s, booked } = await twoTimes()
    let off: Promise<{ status: number }> | undefined
    const c = await payload.db.pool.connect()
    let gone: Promise<unknown>
    try {
      await c.query('BEGIN')
      await c.query('SELECT 1 FROM consultation_slots WHERE id = $1 FOR UPDATE', [booked])
      gone = deletePerson(payload, s.id).catch((e: { cause?: { code?: string } }) => e.cause?.code ?? e)
      await blocked(1)
      off = boss.send('PATCH', `/users/${person.id}`, { deactivatedAt: '2001-01-01T00:00:00.000Z' })
      await blocked(2)
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    expect([await gone, (await off).status]).toEqual([true, 200])
  })

  it('a student books again with the Adviser who withdrew their time, while that Adviser is switched off', async () => {
    const { person, s, withdrawn: target, booked: old } = await twoTimes() // `target` has the lower id, so the switch-off locks it first
    await q(payload, 'UPDATE consultation_slots SET cancelled_at = NULL, booked_by_id = NULL, booked_at = NULL WHERE id = $1', [target])
    await q(payload, 'UPDATE consultation_slots SET cancelled_at = now() WHERE id = $1', [old])
    const db = payload.db.drizzle
    const ended = (work: Promise<unknown>) => work.then(() => 'done', (e: { message: string; cause?: { code?: string } }) => e.cause?.code ?? e.message)
    let off: Promise<string> | undefined
    const booking = ended(db.transaction((tx) => {
      // The very moment between its two statements on the times.
      const slow = {
        execute: async (query: Parameters<typeof tx.execute>[0]) => {
          if (JSON.stringify((query as unknown as { queryChunks: unknown[] }).queryChunks).includes('booked_at = now()')) {
            off = ended(db.transaction(async (other) => {
              await other.execute(sql`SELECT 1 FROM users WHERE id = ${person.id} FOR UPDATE`) // as src/staff/rules.ts
              await releaseSlots(other, person.id)
            }))
            await Promise.race([off, blocked(1)])
          }
          return tx.execute(query)
        },
      } as typeof tx
      return bookSlot(slow, s.id, target)
    }))
    const both = [await booking, await off]
    expect(off).toBeDefined()
    expect(both).not.toContain('40P01')
  })
})

describe('a company name in a refusal', () => {
  it('is in no line of the log, whatever marks it holds', async () => {
    const sales = await staffBrowser(payload, 'sales')
    const mail = fakeMail(payload)
    const name = `Zebra"Quokka\n\\"Okapi$& “Numbat” «Dingo» ${crypto.randomUUID()}`
    const one = await newCompany(payload, mail, sales, { companyName: name })
    const other = await newCompany(payload, mail, sales)
    const again = await newQuote(payload, { companyName: name })
    const said: string[] = []
    const lines = await logOf(payload, async () => {
      for (const [path, body] of [['invite-from-quote', { quote: again.id }], ['link-quote', { quote: one.quote.id, company: other.company }]] as const) {
        const res = await sales.send('POST', `/company-members/${path}`, body)
        expect(res.status).toBe(409)
        said.push(JSON.stringify(res.body))
      }
    })
    for (const text of said) expect(text).toContain('Quokka')
    expect(lines.length).toBeGreaterThan(0)
    expect(lines.join('\n')).not.toMatch(/Zebra|Quokka|Okapi|Numbat|Dingo/)
  })
})
