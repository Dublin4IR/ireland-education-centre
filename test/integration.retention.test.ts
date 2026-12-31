import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { newAccount, newEmail, PASSWORD, settle, signIn, waiting } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { seen } from './fakeS3'
import { newSlot } from './portal.helpers'
import { AFTER_TIER_1, AFTER_TIER_2, ago, clean, newCase, newPerson, noAdapter, NOW, personThere, q, quiet, refuseWrites, stateOf, WHOLE, workingMail } from './retention.helpers'
import { deletePerson } from '../src/accounts/deletePerson'
import { deleteEmptyCompanies, deleteOldCases, deleteOldPapers, deleteUnusedAccounts } from '../src/jobs/retention'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof workingMail>
let errors: ReturnType<typeof quiet>
beforeAll(async () => {
  payload = await payloadInstance()
  errors = quiet(payload)
})
beforeEach(async () => {
  mail = workingMail(payload)
  errors.mockClear()
  await clean(payload)
})
afterAll(async () => {
  await clean(payload)
  noAdapter(payload)
  await payload.destroy()
})
const later = (days: number) => new Date(NOW.getTime() + days * 86_400_000)

describe('tier 1: papers and answers', () => {
  it('stays a day before and exactly at 12 months, goes a day after; proof, dates and the record stay; a second run changes nothing', async () => {
    const [before, exact, after] = [await newCase(payload, { closed: await ago(payload, '12 months', 1) }), await newCase(payload, { closed: await ago(payload, '12 months') }), await newCase(payload, { closed: await ago(payload, '12 months', -1) })]
    expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 1 })
    expect(await stateOf(payload, before)).toEqual(WHOLE)
    expect(await stateOf(payload, exact)).toEqual(WHOLE)
    expect(await stateOf(payload, after)).toEqual(AFTER_TIER_1)
    const row = () => q(payload, 'SELECT * FROM applications WHERE id = $1', [after.id])
    const first = await row()
    expect(first[0]).toMatchObject({ student_name: 'Retention Test', status: 'enrolled', outcome: 'enrolled' })
    expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 0 })
    expect(await row()).toEqual(first)
  })

  it('never touches an open application, however old, nor one whose papers went already', async () => {
    const open = await newCase(payload)
    await q(payload, `UPDATE applications SET submitted_at = now() - interval '9 years', created_at = now() - interval '9 years' WHERE id = $1`, [open.id])
    const done = await newCase(payload, { closed: await ago(payload, '40 months'), papersDeleted: await ago(payload, '20 months') })
    expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 0 })
    expect(await stateOf(payload, open)).toEqual(WHOLE)
    expect(await stateOf(payload, done)).toEqual({ ...WHOLE, papersDeleted: true }) // not opened a second time
  })

  it('an Admin who is opening the application again at that moment wins: nothing of it goes', async () => {
    const c = await newCase(payload, { closed: await ago(payload, '13 months') })
    const other = await newCase(payload, { closed: await ago(payload, '13 months') })
    const done = await whileHeld(payload, [`UPDATE applications SET status = 'offer', closed_at = NULL, outcome = NULL WHERE id = $1`, c.id], () => deleteOldPapers(payload, NOW))
    expect(done).toEqual({ papers: 1 }) // the other one
    expect(await stateOf(payload, c)).toEqual(WHOLE)
    expect(await stateOf(payload, other)).toEqual(AFTER_TIER_1)
  })

  it('a real reopening and the job at the same time: either open and whole, or closed and refused', async () => {
    const admin = await staffBrowser(payload, 'admin')
    for (let i = 0; i < 16; i++) {
      const c = await newCase(payload, { closed: await ago(payload, '13 months') })
      const reopen = () => admin.change(c.id, { status: 'offer', loadedStatus: 'enrolled' })
      const [res] = await Promise.all([reopen(), i % 2 ? deleteOldPapers(payload, NOW) : new Promise((r) => setTimeout(r, i * 4)).then(() => deleteOldPapers(payload, NOW))])
      await settle()
      const state = await stateOf(payload, c)
      if (res.status === 200) expect(state).toEqual({ ...WHOLE, events: 3 })
      else {
        expect(res.status).toBe(400)
        expect(state).toEqual(AFTER_TIER_1)
      }
    }
  })

  it('a fault on one application leaves that one whole, with its files, and the others done; the job fails with counts only', async () => {
    const closed = await ago(payload, '13 months')
    const cases = [await newCase(payload, { closed }), await newCase(payload, { closed }), await newCase(payload, { closed })]
    seen.length = 0
    // Its last write is refused, after its papers were deleted in the same transaction.
    const error = await refuseWrites(payload, 'applications', cases[1].id, () => deleteOldPapers(payload, NOW).catch((e: Error) => e))
    expect((error as Error).message).toBe('1 row(s) could not be cleaned up and were left whole. The other 2 are done.')
    expect(await stateOf(payload, cases[1])).toEqual(WHOLE)
    expect(seen).not.toContain(`DELETE ${cases[1].paper.key}`) // S3 is asked only after the commit
    for (const c of [cases[0], cases[2]]) expect(await stateOf(payload, c)).toEqual(AFTER_TIER_1)
    expect(JSON.stringify(errors.mock.calls)).not.toMatch(/@|Retention|private/)
    expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 1 }) // the next night
    expect(await stateOf(payload, cases[1])).toEqual(AFTER_TIER_1)
  })

  it('keeps our own "account deleted" note, and works after the account went', async () => {
    const c = await newCase(payload)
    expect(await deletePerson(payload, c.student!)).toBe(true)
    await q(payload, 'UPDATE applications SET closed_at = $2 WHERE id = $1', [c.id, await ago(payload, '13 months')])
    expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 1 })
    expect(await q(payload, 'SELECT note FROM application_events WHERE application_id = $1 AND note IS NOT NULL', [c.id])).toEqual([{ note: 'account deleted' }])
  })
})

describe('tier 2: the short record, its history and enrolment proof', () => {
  const papersDeleted = '2024-01-01T00:00:00.000Z'
  it('stays a day before and exactly at 72 months, goes a day after, with nothing left but one log line a file', async () => {
    const make = async (days: number) => newCase(payload, { closed: await ago(payload, '72 months', days) })
    const [before, exact, after] = [await make(1), await make(0), await make(-1)]
    expect(await deleteOldCases(payload, NOW)).toEqual({ cases: 0 }) // tier 1 goes first, behind its own cap
    expect(await stateOf(payload, after)).toEqual(WHOLE)
    expect(await deleteOldPapers(payload, NOW)).toEqual({ papers: 3 })
    expect(await deleteOldCases(payload, NOW)).toEqual({ cases: 1 })
    expect(await stateOf(payload, before)).toEqual(AFTER_TIER_1)
    expect(await stateOf(payload, exact)).toEqual(AFTER_TIER_1)
    expect(await stateOf(payload, after)).toEqual(AFTER_TIER_2)
    expect(await deleteOldCases(payload, NOW)).toEqual({ cases: 0 })
    expect(await personThere(payload, after.student!)).toBe(true) // the account has its own rule
  })

  it('works where the account was deleted long ago, proof that the student or staff added included', async () => {
    const adviser = await newStaff(payload, 'adviser')
    const own = await newCase(payload) // its proof has no staff member: the student added it
    const c = await newCase(payload)
    await q(payload, 'UPDATE student_documents SET uploaded_by_user_id = $2 WHERE id = $1', [c.proof.id, adviser.id])
    for (const { id, student } of [c, own]) {
      expect(await deletePerson(payload, student!)).toBe(true)
      await q(payload, 'UPDATE applications SET closed_at = $2 WHERE id = $1', [id, await ago(payload, '73 months')])
    }
    expect([(await stateOf(payload, c)).proof.file, (await stateOf(payload, own)).proof.file]).toEqual([true, true])
    await deleteOldPapers(payload, NOW)
    expect(await deleteOldCases(payload, NOW)).toEqual({ cases: 2 })
    expect([await stateOf(payload, c), await stateOf(payload, own)]).toEqual([AFTER_TIER_2, AFTER_TIER_2])
  })

  it('in both tiers no file is touched when the commit itself fails', async () => {
    for (const [run, closed, papers] of [[deleteOldPapers, '13 months', null], [deleteOldCases, '73 months', papersDeleted]] as const) {
      const c = await newCase(payload, { closed: await ago(payload, closed), papersDeleted: papers })
      seen.length = 0
      await refuseWrites(payload, 'applications', c.id, () => expect(run(payload, NOW)).rejects.toThrow('1 row(s)'), 'commit')
      expect(seen.filter((s) => s.startsWith('DELETE'))).toEqual([])
      expect(await stateOf(payload, c)).toEqual({ ...WHOLE, papersDeleted: papers !== null })
      await run(payload, NOW)
      expect((await stateOf(payload, c)).paper.file).toBe(false) // the next night does it
    }
  })

  it('both tiers lock the account before the application, as reopening and deleting a person do', async () => {
    for (const [run, closed, papers] of [[deleteOldPapers, '13 months', null], [deleteOldCases, '73 months', papersDeleted]] as const) {
      const c = await newCase(payload, { closed: await ago(payload, closed), papersDeleted: papers })
      // The job waits for the account; meanwhile its holder can still take the application, so the two cannot lock each other up.
      await whileHeld<unknown>(payload, ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', c.student!], () => run(payload, NOW), [['SELECT 1 FROM applications WHERE id = $1 FOR UPDATE NOWAIT', c.id]])
      expect((await stateOf(payload, c)).answers).toBe(false)
    }
  })

  it('one that is opened again at that moment stays', async () => {
    const c = await newCase(payload, { closed: await ago(payload, '73 months'), papersDeleted })
    const done = await whileHeld(payload, [`UPDATE applications SET status = 'offer', closed_at = NULL, outcome = NULL WHERE id = $1`, c.id], () => deleteOldCases(payload, NOW))
    expect(done).toEqual({ cases: 0 })
    expect(await stateOf(payload, c)).toEqual({ ...WHOLE, papersDeleted: true })
  })

  it('a fault on one leaves it whole and the others done', async () => {
    const closed = await ago(payload, '73 months')
    const [bad, good] = [await newCase(payload, { closed, papersDeleted }), await newCase(payload, { closed, papersDeleted })]
    await refuseWrites(payload, 'applications', bad.id, () => expect(deleteOldCases(payload, NOW)).rejects.toThrow('1 row(s)'))
    expect(await stateOf(payload, bad)).toEqual({ ...WHOLE, papersDeleted: true })
    expect((await stateOf(payload, good)).exists).toBe(false)
  })
})

describe('unused accounts', () => {
  const warnedAt = async (id: string) => (await q(payload, 'SELECT dormant_warned_at, dormant_delete_after FROM accounts WHERE id = $1', [id]))[0]

  it('without an email adapter nobody is warned and nobody is deleted, though Payload answers as if it had sent', async () => {
    const lastSignin = await ago(payload, '30 months')
    const [fresh, warned] = [await newPerson(payload, { lastSignin }), await newPerson(payload, { lastSignin, warned: await ago(payload, '90 days') })]
    noAdapter(payload)
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 0, unusedAccounts: 0 })
    expect(mail).toEqual([])
    expect(await warnedAt(fresh.id)).toMatchObject({ dormant_warned_at: null })
    expect(await personThere(payload, warned.id)).toBe(true)
  })

  it('warns after 24 months, not a day before or exactly at it; students and company people, and by the day the account was made if they never signed in', async () => {
    const at = (days: number) => ago(payload, '24 months', days)
    const people = {
      before: await newPerson(payload, { lastSignin: await at(1) }),
      exact: await newPerson(payload, { lastSignin: await at(0) }),
      after: await newPerson(payload, { lastSignin: await at(-1) }),
      company: await newPerson(payload, { kind: 'company', lastSignin: await at(-1) }),
      never: await newPerson(payload, { created: await at(-1) }),
      neverYoung: await newPerson(payload, { created: await at(1) }),
      oldButUsed: await newPerson(payload, { created: await at(-900), lastSignin: await at(500) }),
      unconfirmed: await newPerson(payload, { verified: false, created: await at(-1) }),
    }
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 3, unusedAccounts: 0 })
    const told = [people.after, people.company, people.never]
    expect(mail.map((m) => m.to).sort()).toEqual(told.map((p) => p.email).sort())
    for (const [name, p] of Object.entries(people)) expect(Boolean((await warnedAt(p.id)).dormant_warned_at), name).toBe(told.includes(p))
    const day = new Intl.DateTimeFormat('en-IE', { dateStyle: 'long', timeZone: 'Europe/Dublin' }).format(later(30))
    expect(mail[0].html).toContain(`before ${day}`)
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 0, unusedAccounts: 0 }) // the same night again: no second email
    expect(mail).toHaveLength(3)
  })

  it('deletes after the waiting days, not a day before or exactly at them, through the ordinary person delete', async () => {
    const p = await newPerson(payload, { lastSignin: await ago(payload, '25 months') })
    const c = await newCase(payload, { student: p.id, closed: await ago(payload, '2 months') })
    const draft = await newCase(payload, { student: p.id, sent: false }) // does not keep an account alive
    await deleteUnusedAccounts(payload, NOW)
    for (const days of [29, 30]) {
      expect(await deleteUnusedAccounts(payload, later(days))).toEqual({ warnings: 0, unusedAccounts: 0 })
      expect(await personThere(payload, p.id)).toBe(true)
    }
    expect(await deleteUnusedAccounts(payload, later(31))).toEqual({ warnings: 0, unusedAccounts: 1 })
    expect(await personThere(payload, p.id)).toBe(false)
    expect((await stateOf(payload, draft)).exists).toBe(false)
    expect(await stateOf(payload, c)).toMatchObject({ exists: true, answers: false, notes: 0, paper: { row: false, file: false } }) // the short record stays (D-148)
    expect(await deleteUnusedAccounts(payload, later(31))).toEqual({ warnings: 0, unusedAccounts: 0 })
  })

  it('the last admin of a company goes too (doc 07 7.1); the company and the others stay', async () => {
    const [{ id: company }] = await q(payload, `INSERT INTO companies (name) VALUES ('Retention last admin') RETURNING id`)
    const boss = await newPerson(payload, { kind: 'company', lastSignin: await ago(payload, '30 months'), warned: await ago(payload, '40 days') })
    const other = await newPerson(payload, { kind: 'company', lastSignin: NOW.toISOString() })
    await q(payload, `INSERT INTO company_members (company_id, account_id, member_role) VALUES ($1, $2, 'company_admin'), ($1, $3, 'member')`, [company, boss.id, other.id])
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 0, unusedAccounts: 1 })
    expect(await q(payload, 'SELECT account_id FROM company_members WHERE company_id = $1', [company])).toEqual([{ account_id: other.id }])
    expect(await deleteEmptyCompanies(payload, NOW)).toEqual({ companies: 0 })
  })

  it('an open sent application or a consultation to come keeps the account, warned or not', async () => {
    const lastSignin = await ago(payload, '30 months')
    const warned = await ago(payload, '90 days')
    const [applied, booked, appliedWarned] = [await newPerson(payload, { lastSignin }), await newPerson(payload, { lastSignin }), await newPerson(payload, { lastSignin, warned })]
    await newCase(payload, { student: applied.id })
    const c = await newCase(payload, { student: appliedWarned.id })
    await newSlot(payload, (await newStaff(payload, 'adviser')).id, `now() + interval '3 days'`, booked.id)
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 0, unusedAccounts: 0 })
    expect(mail).toEqual([])
    // Its case closes later: the old warning does not count, so the person is warned again before anything goes.
    await q(payload, `UPDATE applications SET closed_at = now(), outcome = 'enrolled', status = 'enrolled' WHERE id = $1`, [c.id])
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 1, unusedAccounts: 0 })
    expect(mail.map((m) => m.to)).toEqual([appliedWarned.email])
  })

  it('a real sign-in clears the warning and its date', async () => {
    const s = await newAccount(payload, { name: 'Retention Test' })
    await q(payload, `UPDATE accounts SET last_signin_at = $2 WHERE id = $1`, [s.id, await ago(payload, '30 months')])
    await deleteUnusedAccounts(payload, NOW)
    expect((await warnedAt(s.id)).dormant_delete_after).not.toBeNull()
    expect((await signIn(s.email)).status).toBe(200)
    expect(await warnedAt(s.id)).toEqual({ dormant_warned_at: null, dormant_delete_after: null })
    expect(await deleteUnusedAccounts(payload, later(31))).toEqual({ warnings: 0, unusedAccounts: 0 })
  })

  it('a shorter waiting time set after the email does not shorten the wait of who got it; a longer one lengthens it', async () => {
    const p = await newPerson(payload, { lastSignin: await ago(payload, '25 months') })
    await deleteUnusedAccounts(payload, NOW)
    const set = (dormantWarningDays: number) => payload.updateGlobal({ slug: 'retention-settings', data: { dormantWarningDays } })
    try {
      await set(7)
      expect(await deleteUnusedAccounts(payload, later(8))).toMatchObject({ unusedAccounts: 0 })
      expect(await deleteUnusedAccounts(payload, later(30))).toMatchObject({ unusedAccounts: 0 })
      await set(60)
      expect(await deleteUnusedAccounts(payload, later(31))).toMatchObject({ unusedAccounts: 0 })
      expect(await personThere(payload, p.id)).toBe(true)
      await set(7)
      expect(await deleteUnusedAccounts(payload, later(31))).toMatchObject({ unusedAccounts: 1 })
    } finally {
      await set(30)
    }
  })

  it('someone whose email could not be sent is not marked as warned; the others are, and the job fails with counts only', async () => {
    const lastSignin = await ago(payload, '25 months')
    const [bad, good] = [await newPerson(payload, { lastSignin }), await newPerson(payload, { lastSignin })]
    const send = payload.sendEmail
    payload.sendEmail = (async (m: { to: string }) => {
      if (m.to === bad.email) throw new Error(`refused ${bad.email}`)
      return send(m as never)
    }) as typeof send
    const error = (await deleteUnusedAccounts(payload, NOW).catch((e: Error) => e)) as Error
    expect(error.message).toContain('1 row(s)')
    expect(error.message + JSON.stringify(errors.mock.calls)).not.toContain('@')
    expect(await warnedAt(bad.id)).toEqual({ dormant_warned_at: null, dormant_delete_after: null })
    expect((await warnedAt(good.id)).dormant_warned_at).not.toBeNull()
  })

  it('the service refuses every warning, night after night: nobody is ever deleted unwarned, also a month later; the notice counts from the night it was sent', async () => {
    const p = await newPerson(payload, { lastSignin: await ago(payload, '25 months') })
    const send = payload.sendEmail
    payload.sendEmail = (async () => { throw new Error('429 daily_quota_exceeded') }) as typeof send
    for (const day of [0, 1, 31, 32, 62]) await expect(deleteUnusedAccounts(payload, later(day))).rejects.toThrow('1 row(s)')
    expect(await personThere(payload, p.id)).toBe(true)
    payload.sendEmail = send
    expect(await deleteUnusedAccounts(payload, later(63))).toEqual({ warnings: 1, unusedAccounts: 0 })
    expect(await deleteUnusedAccounts(payload, later(92))).toEqual({ warnings: 0, unusedAccounts: 0 })
    expect(await personThere(payload, p.id)).toBe(true)
  })

  // Runs `during` in the middle of the first email.
  const duringFirstEmail = (during: () => Promise<unknown>) => {
    const send = payload.sendEmail
    let first = true
    payload.sendEmail = (async (m: never) => {
      const now = first
      first = false
      if (now) await during()
      return send(m)
    }) as typeof send
  }

  it('someone who signs in after the list was made, before their turn, gets no email', async () => {
    const lastSignin = await ago(payload, '25 months')
    const [a, b] = [await newPerson(payload, { lastSignin }), await newPerson(payload, { lastSignin })].sort((x, y) => (x.id < y.id ? -1 : 1))
    duringFirstEmail(() => q(payload, 'UPDATE accounts SET last_signin_at = now() WHERE id = $1', [b.id]))
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 1, unusedAccounts: 0 })
    expect(mail.map((m) => m.to)).toEqual([a.email])
  })

  it('someone who signs in while their email is being sent does not wait for it and is not marked as warned', async () => {
    const p = await newPerson(payload, { lastSignin: await ago(payload, '25 months') })
    duringFirstEmail(() => q(payload, 'UPDATE accounts SET last_signin_at = now() WHERE id = $1', [p.id]))
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 0, unusedAccounts: 0 })
    expect(await warnedAt(p.id)).toEqual({ dormant_warned_at: null, dormant_delete_after: null })
  })

  it('two runs at once send each person one warning', async () => {
    const lastSignin = await ago(payload, '25 months')
    const people = await Promise.all(Array.from({ length: 12 }, () => newPerson(payload, { lastSignin })))
    // The second run goes through while the first is in the middle of an email.
    let second: Awaited<ReturnType<typeof deleteUnusedAccounts>> | undefined
    duringFirstEmail(async () => void (second = await deleteUnusedAccounts(payload, NOW)))
    expect(await deleteUnusedAccounts(payload, NOW)).toEqual({ warnings: 1, unusedAccounts: 0 })
    expect(second).toEqual({ warnings: 11, unusedAccounts: 0 })
    expect(mail.map((m) => m.to).sort()).toEqual(people.map((p) => p.email).sort())
  })

  describe('at the very moment of the delete', () => {
    const doomed = async () => newPerson(payload, { lastSignin: await ago(payload, '30 months'), warned: await ago(payload, '40 days') })

    it('a sign-in that is just being saved keeps the account', async () => {
      const p = await doomed()
      const done = await whileHeld(payload, ['UPDATE accounts SET last_signin_at = now(), dormant_warned_at = NULL WHERE id = $1', p.id], () => deleteUnusedAccounts(payload, NOW))
      expect(done).toMatchObject({ unusedAccounts: 0 })
      expect(await personThere(payload, p.id)).toBe(true)
    })

    it('an application that is just being sent keeps the account and stays open', async () => {
      const p = await doomed()
      const c = await newCase(payload, { student: p.id, sent: false })
      // As the send endpoint does it: the account is locked, not changed, so only a new statement sees the application.
      const done = await whileHeld(payload, ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', p.id], () => deleteUnusedAccounts(payload, NOW), [[`UPDATE applications SET status = 'sent_to_iec', submitted_at = now() WHERE id = $1`, c.id]])
      expect(done).toMatchObject({ unusedAccounts: 0 })
      expect(await personThere(payload, p.id)).toBe(true)
      expect(await stateOf(payload, c)).toEqual(WHOLE)
    })

    it('a real sign-in at the same time: signed in and kept, or not signed in and gone, never half', async () => {
      for (let i = 0; i < 24; i++) {
        const s = await newAccount(payload, { name: 'Retention Test' })
        await q(payload, 'UPDATE accounts SET last_signin_at = $2, dormant_warned_at = $3 WHERE id = $1', [s.id, await ago(payload, '30 months'), await ago(payload, '40 days')])
        // Payload's login reads the row twice and answers 500 when it went in between; `signIn` throws on that. It counts as
        // "not signed in" here, and the account must then be gone.
        const login = signIn(s.email, PASSWORD).then((r) => r.status === 200, () => false)
        const [signedIn] = await Promise.all([login, new Promise((r) => setTimeout(r, i * 8)).then(() => deleteUnusedAccounts(payload, NOW))])
        expect(await personThere(payload, s.id)).toBe(signedIn)
      }
    })
  })
})

describe('empty companies (D-234)', () => {
  const company = async (since: string | null = null, member: 'joined' | 'invited' | 'ended' | null = null) => {
    const name = `Retention ${crypto.randomUUID()}`
    const [{ id }] = await q(payload, `INSERT INTO companies (name, empty_since) VALUES ($1, $2) RETURNING id`, [name, since])
    if (member === 'joined') await q(payload, `INSERT INTO company_members (company_id, account_id, member_role) VALUES ($1, $2, 'company_admin')`, [id, (await newPerson(payload, { kind: 'company' })).id])
    if (member === 'invited' || member === 'ended')
      await q(payload, `INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at) VALUES ($1, 'r@test.invalid', 'member', $2, $3::timestamptz + $4::interval)`, [id, name, NOW.toISOString(), member === 'invited' ? '1 day' : '-1 day'])
    const [{ id: quote }] = await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, company_id) VALUES ($1, 'c', 'r@test.invalid', 'Other', $2) RETURNING id`, [name, id])
    return { id: id as string, quote: quote as string }
  }
  const since = async (id: string) => (await q(payload, 'SELECT empty_since FROM companies WHERE id = $1', [id]))[0]?.empty_since as Date | null | undefined

  it('notes since when a company is empty, and forgets it when someone is there again', async () => {
    const old = await ago(payload, '6 months')
    const [empty, still, joined, invited, ended] = [await company(), await company(old), await company(old, 'joined'), await company(old, 'invited'), await company(null, 'ended')]
    expect(await deleteEmptyCompanies(payload, NOW)).toEqual({ companies: 0 })
    expect(await since(empty.id)).toEqual(NOW)
    expect((await since(still.id))?.toISOString()).toBe(old) // the first night counts, not the last
    expect(await since(joined.id)).toBeNull()
    expect(await since(invited.id)).toBeNull()
    expect(await since(ended.id)).toEqual(NOW)
  })

  it('deletes after 12 months, not a day before or exactly at them; the quotes stay as ordinary ones', async () => {
    const [before, exact, after, used] = [await company(await ago(payload, '12 months', 1)), await company(await ago(payload, '12 months')), await company(await ago(payload, '12 months', -1), 'ended'), await company(await ago(payload, '20 months'), 'joined')]
    expect(await deleteEmptyCompanies(payload, NOW)).toEqual({ companies: 1 })
    expect(await since(after.id)).toBeUndefined()
    for (const c of [before, exact, used]) expect(await since(c.id), c.id).not.toBeUndefined()
    expect(await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [after.quote])).toEqual([{ company_id: null }])
    expect(await q(payload, 'SELECT 1 FROM company_members WHERE company_id IS NULL')).toEqual([]) // no invite left without a company
    expect(await deleteEmptyCompanies(payload, NOW)).toEqual({ companies: 0 })
  })

  it('an invite that is just being made keeps the company', async () => {
    const c = await company(await ago(payload, '13 months'))
    const done = await whileHeld(payload, ['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE', c.id], () => deleteEmptyCompanies(payload, NOW), [
      [`INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at) VALUES ($1, 'new@test.invalid', 'member', gen_random_uuid()::text, now() + interval '7 days')`, c.id],
    ])
    expect(done).toEqual({ companies: 0 })
    expect(await since(c.id)).not.toBeUndefined()
  })

  it('Sales inviting from the quote at the same time never fails and never locks up', async () => {
    const sales = await staffBrowser(payload, 'sales')
    for (let i = 0; i < 6; i++) {
      const c = await company(await ago(payload, '13 months'))
      const email = newEmail() // its own, and typed: the sender of a quote is invited to a company we have only when they are an admin there
      await q(payload, 'UPDATE quote_requests SET email = $2 WHERE id = $1', [c.quote, email])
      const [res] = await Promise.all([sales.send('POST', '/company-members/invite-from-quote', { quote: c.quote, email }), new Promise((r) => setTimeout(r, i * 3)).then(() => deleteEmptyCompanies(payload, NOW))])
      await settle()
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const [{ company_id }] = await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [c.quote])
      expect(company_id).toBe(res.body.company) // the old company, or a new one, but always one that exists
      expect(await since(company_id)).not.toBeUndefined()
    }
  })

  it('an ended invite that is just being sent again keeps the company; after the delete the invite is gone and nobody gets a dead link', async () => {
    const sales = await staffBrowser(payload, 'sales')
    const ended = async () => {
      const c = await company(await ago(payload, '13 months'), 'ended')
      const [{ id: member }] = await q(payload, 'SELECT id FROM company_members WHERE company_id = $1', [c.id])
      return { ...c, member: member as string, resend: () => sales.send('POST', '/company-members/resend', { member }) }
    }
    const blocked = (text: string) => vi.waitFor(async () => expect((await q(payload, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE $1`, [text])).length).toBeGreaterThan(0), 10_000)
    const c = await ended()
    // The resend is held at the invite. It must have the company by then, so the job waits behind it.
    let sending: ReturnType<typeof c.resend> | undefined
    const job = await whileHeld(payload, ['SELECT 1 FROM company_members WHERE id = $1 FOR UPDATE', c.member], async () => {
      sending = c.resend()
      await blocked('%FROM company_members WHERE id%')
      return deleteEmptyCompanies(payload, NOW)
    })
    expect((await sending!).status).toBe(200)
    expect(job).toEqual({ companies: 0 })
    expect(await q(payload, 'SELECT company_id, invite_expires_at > now() AS open FROM company_members WHERE id = $1', [c.member])).toEqual([{ company_id: c.id, open: true }])

    const late = await ended()
    await deleteEmptyCompanies(payload, NOW)
    expect((await late.resend()).status).toBe(404)
    await settle()
    expect(mail).toHaveLength(1)
  })

  it('a resend and the job at the same time: sent and kept, or refused and gone', async () => {
    const sales = await staffBrowser(payload, 'sales')
    for (let i = 0; i < 24; i++) {
      const c = await company(await ago(payload, '13 months'), 'ended')
      const [{ id: member }] = await q(payload, 'SELECT id FROM company_members WHERE company_id = $1', [c.id])
      const [res] = await Promise.all([sales.send('POST', '/company-members/resend', { member }), new Promise((r) => setTimeout(r, i)).then(() => deleteEmptyCompanies(payload, NOW))])
      await settle()
      expect([200, 404]).toContain(res.status)
      expect((await since(c.id)) !== undefined).toBe(res.status === 200)
    }
  })

  it('someone who is just joining by an invite that ends at that moment keeps the company', async () => {
    const c = await company(await ago(payload, '13 months'), 'ended')
    const person = await newPerson(payload, { kind: 'company' })
    const [{ id: member }] = await q(payload, 'SELECT id FROM company_members WHERE company_id = $1', [c.id])
    const done = await whileHeld(payload, ['SELECT 1 FROM company_members WHERE id = $1 FOR UPDATE', member], () => deleteEmptyCompanies(payload, NOW), [
      [`UPDATE company_members SET account_id = $1, invite_email = NULL, invite_token_hash = NULL, invite_expires_at = NULL WHERE id = '${member}'`, person.id],
    ])
    expect(done).toEqual({ companies: 0 })
    expect(await q(payload, 'SELECT company_id FROM company_members WHERE id = $1', [member])).toEqual([{ company_id: c.id }])
  })

  it('locks the quotes before the company, as an invite from a quote does', async () => {
    const c = await company(await ago(payload, '13 months'))
    const done = await whileHeld(payload, ['SELECT 1 FROM quote_requests WHERE id = $1 FOR UPDATE', c.quote], () => deleteEmptyCompanies(payload, NOW), [['SELECT 1 FROM companies WHERE id = $1 FOR UPDATE NOWAIT', c.id]])
    expect(done).toEqual({ companies: 1 })
  })
})
