import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deleteOldLeads } from '../src/leads/data'
import { api, fakeMail } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { q } from './leads.helpers'

const SECRET = 'fake-cron-secret-1234'
// A fixed "today", so "exactly 12 months ago" is exact: 15 June 2026 at noon.
const NOW = new Date('2027-06-15T12:00:00.000Z')
const LIMIT = '2026-06-15T12:00:00.000Z'
const DAY = 86_400_000
const at = (offset: number, from = LIMIT) => new Date(new Date(from).getTime() + offset * DAY).toISOString()

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('CRON_SECRET', SECRET)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
let mail: ReturnType<typeof fakeMail>
beforeEach(async () => {
  vi.stubEnv('CRON_SECRET', SECRET)
  mail = fakeMail(payload)
  // The cap counts the whole table, so each test starts from an empty one (this database is only for tests).
  await q(payload, 'DELETE FROM quote_requests; DELETE FROM signups')
})

const key = () => crypto.randomUUID().slice(0, 8)
const quote = async (tag: string, createdAt: string, actedOn: string | null = null) => {
  await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, status, acted_on, created_at) VALUES ($1, 'c', $2, 'Other', $3, $4, $5)`, [tag, `${tag}@test.invalid`, actedOn ? 'contacted' : 'new', actedOn, createdAt])
}
const signup = async (tag: string, createdAt: string, confirmedAt: string | null = null) => {
  await q(payload, `INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash, confirmed_at, created_at) VALUES ($1, '5', true, $2, $3, $4)`, [`${tag}@test.invalid`, `h-${tag}-${key()}`, confirmedAt, createdAt])
}
const left = async (tag: string) => ({
  quote: (await q(payload, 'SELECT 1 FROM quote_requests WHERE company_name = $1', [tag])).length === 1,
  signup: (await q(payload, 'SELECT 1 FROM signups WHERE email = $1', [`${tag}@test.invalid`])).length === 1,
})

describe('the leads job (D-146, D-162)', () => {
  it('un-actioned quotes go when older than the limit: a day before stays, exactly at it stays, a day after goes', async () => {
    const [before, exact, after] = [`b${key()}`, `e${key()}`, `a${key()}`]
    await quote(before, at(1))
    await quote(exact, at(0))
    await quote(after, at(-1))
    await deleteOldLeads(payload, NOW)
    expect([(await left(before)).quote, (await left(exact)).quote, (await left(after)).quote]).toEqual([true, true, false])
  })

  it('answered quotes are counted from the answer, not from when they came in', async () => {
    const old = at(-400)
    const [recent, exact, over, fresh] = [`r${key()}`, `e${key()}`, `o${key()}`, `f${key()}`]
    await quote(recent, old, at(1)) // came in long ago, answered a day inside the limit
    await quote(exact, old, at(0))
    await quote(over, old, at(-1))
    await quote(fresh, at(-1), at(-1)) // came in late, answered late: still one day over the limit from its answer
    await deleteOldLeads(payload, NOW)
    expect([(await left(recent)).quote, (await left(exact)).quote, (await left(over)).quote, (await left(fresh)).quote]).toEqual([true, true, false, false])
  })

  it('an old quote answered recently is kept, and a new one nobody answered is kept', async () => {
    const [a, b] = [`a${key()}`, `b${key()}`]
    await quote(a, at(-900), at(200))
    await quote(b, at(300))
    await deleteOldLeads(payload, NOW)
    expect([(await left(a)).quote, (await left(b)).quote]).toEqual([true, true])
  })

  it('sign-ups count from the confirmation, or from the day they were made when never confirmed', async () => {
    const t = Object.fromEntries(['unBefore', 'unExact', 'unAfter', 'conBefore', 'conExact', 'conAfter'].map((n) => [n, `${n.toLowerCase()}${key()}`]))
    await signup(t.unBefore, at(1))
    await signup(t.unExact, at(0))
    await signup(t.unAfter, at(-1))
    await signup(t.conBefore, at(-500), at(1))
    await signup(t.conExact, at(-500), at(0))
    await signup(t.conAfter, at(-500), at(-1))
    await deleteOldLeads(payload, NOW)
    const kept = await Promise.all(Object.values(t).map(async (tag) => (await left(tag)).signup))
    expect(kept).toEqual([true, true, false, true, true, false])
  })

  it('reads the period from the retention settings, and the smallest it allows is 3 months', async () => {
    const [kept, gone] = [`k${key()}`, `g${key()}`]
    await quote(kept, at(-60, NOW.toISOString())) // two months before NOW: inside 3 months, though it would be gone at 1
    await quote(gone, at(-100, NOW.toISOString())) // over 3 months before NOW, though kept at 12
    await payload.updateGlobal({ slug: 'retention-settings', data: { leadsMonths: 3 } })
    try {
      await deleteOldLeads(payload, NOW)
    } finally {
      await payload.updateGlobal({ slug: 'retention-settings', data: { leadsMonths: 12 } })
    }
    expect([(await left(kept)).quote, (await left(gone)).quote]).toEqual([true, false])
  })

  it('does nothing to rows made today, and says how many it removed', async () => {
    const [fresh, old] = [`f${key()}`, `o${key()}`]
    await quote(fresh, new Date().toISOString())
    await signup(fresh, new Date().toISOString())
    await quote(old, at(-5))
    const result = await deleteOldLeads(payload, NOW)
    expect(result.quoteRequests).toBeGreaterThanOrEqual(1)
    expect(await left(fresh)).toEqual({ quote: true, signup: true })
    expect((await left(old)).quote).toBe(false)
  })
})

describe('starting it the way Vercel does', () => {
  const start = (authorization = `Bearer ${SECRET}`) => api('POST', '/jobs/delete-old-leads', undefined, { headers: { authorization } })

  it('runs with the secret, and deletes by the real clock', async () => {
    const [old, recent] = [`o${key()}`, `r${key()}`]
    await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) VALUES ($1, 'c', $2, 'Other', now() - interval '13 months'), ($3, 'c', $4, 'Other', now() - interval '11 months')`, [old, `${old}@test.invalid`, recent, `${recent}@test.invalid`])
    const res = await start()
    expect([res.status, res.json]).toEqual([200, { status: 'success' }])
    expect([(await left(old)).quote, (await left(recent)).quote]).toEqual([false, true])
  })

  it('refuses a wrong or missing secret and leaves old rows', async () => {
    const old = `o${key()}`
    await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) VALUES ($1, 'c', $2, 'Other', now() - interval '13 months')`, [old, `${old}@test.invalid`])
    for (const authorization of ['', 'Bearer wrong-secret-123456', SECRET]) expect((await start(authorization)).status).toBe(401)
    expect((await left(old)).quote).toBe(true)
    await q(payload, 'DELETE FROM quote_requests WHERE company_name = $1', [old])
  })
})

// Doc 07 4.6 guard 3: a run that would delete more than 50 rows or 10% of the table, whichever is larger, deletes
// nothing and tells Admin. The screen to confirm a paused run is M11's.
describe('the cap', () => {
  const fill = async (fresh: number, old: number, table: 'quote_requests' | 'signups' = 'quote_requests') => {
    const tag = key()
    const row = table === 'quote_requests'
      ? (when: string, i: string) => `INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) SELECT 'cap-${tag}-${i}-' || g, 'c', 'cap-${tag}-${i}-' || g || '@test.invalid', 'Other', ${when} FROM generate_series(1, ${i === 'fresh' ? fresh : old}) g`
      : (when: string, i: string) => `INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash, created_at) SELECT 'cap-${tag}-${i}-' || g || '@test.invalid', '5', true, 'cap-${tag}-${i}-h' || g, ${when} FROM generate_series(1, ${i === 'fresh' ? fresh : old}) g`
    await q(payload, row(`'${at(100)}'::timestamptz`, 'fresh'))
    await q(payload, row(`'${at(-5)}'::timestamptz`, 'old'))
    return tag
  }
  const count = async (table: string) => (await q(payload, `SELECT count(*)::int AS n FROM ${table}`))[0].n as number

  it('deletes up to 50 rows, or 10% of the table when that is more, and not one more', async () => {
    await fill(400, 50) // 450 rows, the cap is 50: all 50 old ones go
    expect(await deleteOldLeads(payload, NOW)).toEqual({ quoteRequests: 50, signups: 0 })
    expect(await count('quote_requests')).toBe(400)
    await q(payload, 'DELETE FROM quote_requests')
    await fill(900, 100) // 1,000 rows, the cap is 100
    expect(await deleteOldLeads(payload, NOW)).toEqual({ quoteRequests: 100, signups: 0 })
    await q(payload, 'DELETE FROM quote_requests')
    await fill(900, 101) // 1,001 rows, the cap is 100.1: 101 is over
    await expect(deleteOldLeads(payload, NOW)).rejects.toMatchObject({ name: 'TooManyToDelete' })
    expect(await count('quote_requests')).toBe(1001)
  })

  it('stops at 51 in a small table, and a small table is judged by 50, not by 10%', async () => {
    await fill(10, 51)
    await expect(deleteOldLeads(payload, NOW)).rejects.toMatchObject({ name: 'TooManyToDelete' })
    expect(await count('quote_requests')).toBe(61)
    await q(payload, 'DELETE FROM quote_requests')
    await fill(0, 50) // the whole table is old and it is still only 50
    expect((await deleteOldLeads(payload, NOW)).quoteRequests).toBe(50)
  })

  it('judges each table by itself, and one over the cap holds back the other: nothing is deleted', async () => {
    await fill(5, 10) // quotes: fine on their own
    await fill(5, 60, 'signups') // sign-ups: over
    const error = await deleteOldLeads(payload, NOW).catch((e: Error) => e)
    expect(error).toMatchObject({ name: 'TooManyToDelete', counts: { quoteRequests: { found: 10, limit: 50, rows: 15 }, signups: { found: 60, limit: 50, rows: 65 } } })
    expect([await count('quote_requests'), await count('signups')]).toEqual([15, 65])
  })

  it('tells every active Admin with counts only, the job fails, and the queue does not send it again', async () => {
    const admin = await newStaff(payload, 'admin')
    const tag = await fill(5, 70)
    await q(payload, `UPDATE quote_requests SET created_at = now() - interval '2 years' WHERE created_at = '${at(-5)}'`)
    const start = () => api('POST', '/jobs/delete-old-leads', undefined, { headers: { authorization: `Bearer ${SECRET}` } })
    const res = await start()
    expect(res.status).toBe(500)
    expect(await count('quote_requests')).toBe(75)
    expect(mail).toHaveLength(1)
    expect(mail[0].to).toContain(admin.email)
    expect(mail[0].html).toMatch(/70/)
    expect(mail[0].html).toMatch(/50/)
    const everything = JSON.stringify({ subject: mail[0].subject, html: mail[0].html })
    expect(everything).not.toMatch(new RegExp(`${tag}|test\\.invalid|@`))
    expect(everything).toMatch(/nothing was deleted/i)
    // Vercel's five-minute run would try it again; that must not send a second email.
    await api('GET', '/payload-jobs/run', undefined, { headers: { authorization: `Bearer ${SECRET}` } })
    expect(mail).toHaveLength(1)
    // The next night, with the cause gone, it runs.
    await q(payload, `DELETE FROM quote_requests WHERE company_name LIKE 'cap-${tag}-old-%'`)
    expect((await start()).status).toBe(200)
  })

  it('says the limit as a whole number in the email and in the job error, while the cut-off stays 10%', async () => {
    const admin = await newStaff(payload, 'admin')
    await fill(910, 102) // 1,012 rows: the limit is 101.2, so 102 is over and 101 would pass
    await q(payload, `UPDATE quote_requests SET created_at = now() - interval '2 years' WHERE created_at = '${at(-5)}'`)
    const res = await api('POST', '/jobs/delete-old-leads', undefined, { headers: { authorization: `Bearer ${SECRET}` } })
    expect(res.status).toBe(500)
    expect(mail.find((m) => m.to.includes(admin.email))!.html).toMatch(/the limit is 101\)/)
    expect(JSON.stringify(res.json)).not.toMatch(/101\.2/)
    expect(mail.find((m) => m.to.includes(admin.email))!.html).not.toMatch(/101\.2/)
    expect(await count('quote_requests')).toBe(1012)
    await q(payload, `DELETE FROM quote_requests WHERE company_name LIKE 'cap-%-old-%' AND created_at < now() - interval '2 years' + interval '1 day' AND id IN (SELECT id FROM quote_requests WHERE company_name LIKE 'cap-%-old-%' LIMIT 1)`)
    // 101 old rows of 1,011: under 101.1, the run goes through.
    expect((await api('POST', '/jobs/delete-old-leads', undefined, { headers: { authorization: `Bearer ${SECRET}` } })).status).toBe(200)
    expect(await count('quote_requests')).toBe(910)
  })

  it('a failing mail service does not hide the failure: the job still fails and nothing is deleted', async () => {
    await newStaff(payload, 'admin')
    await fill(5, 70)
    await q(payload, `UPDATE quote_requests SET created_at = now() - interval '2 years' WHERE created_at = '${at(-5)}'`)
    payload.sendEmail = async () => {
      throw new Error('down')
    }
    const res = await api('POST', '/jobs/delete-old-leads', undefined, { headers: { authorization: `Bearer ${SECRET}` } })
    mail = fakeMail(payload)
    expect(res.status).toBe(500)
    expect(await count('quote_requests')).toBe(75)
  })

  it('counts what the delete found, in the same statement, so a count and a delete cannot disagree', async () => {
    await fill(100, 40)
    // Rows made old while the job is working are part of what it counts: the check is on the rows it really removes.
    const real = payload.db.drizzle.transaction.bind(payload.db.drizzle)
    const spy = vi.spyOn(payload.db.drizzle, 'transaction').mockImplementation((async (run: (tx: never) => Promise<unknown>) => {
      await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) SELECT 'late-' || g, 'c', 'late-' || g || '@test.invalid', 'Other', '${at(-5)}' FROM generate_series(1, 30) g`)
      return real(run as never)
    }) as never)
    try {
      await expect(deleteOldLeads(payload, NOW)).rejects.toMatchObject({ name: 'TooManyToDelete', counts: { quoteRequests: { found: 70 } } })
    } finally {
      spy.mockRestore()
    }
    expect(await count('quote_requests')).toBe(170)
  })
})
