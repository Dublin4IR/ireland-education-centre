import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import type { Payload } from 'payload'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { overdueFacts } from '../src/jobs/overdueFacts'
import { api, fakeMail, newAccount, row, signIn } from './accounts.helpers'
import { op, publish, uid } from './facts.helpers'
import { objects } from './fakeS3'
import { newStaff, payloadInstance } from './helpers'
import { logOf } from './images.helpers'
import { clean, newCase, newPerson, noAdapter } from './retention.helpers'

const SECRET = 'fake-cron-secret-1234'
let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
beforeEach(() => {
  mail.length = 0
  vi.stubEnv('CRON_SECRET', SECRET)
})
afterEach(() => vi.unstubAllEnvs())

const query = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const start = (task: string, authorization = `Bearer ${SECRET}`) => api('POST', `/jobs/${task}`, undefined, { headers: { authorization } })
const jobsLeft = async () => (await query('SELECT count(*)::int AS n FROM payload_jobs'))[0].n as number

describe('who may start a job', () => {
  it.each([
    ['no header', ''],
    ['a wrong secret', 'Bearer fake-cron-secret-1235'],
    ['the secret without Bearer', SECRET],
  ])('refuses %s', async (_, authorization) => {
    const before = await jobsLeft()
    expect((await start('clear-old-logs', authorization)).status).toBe(401)
    for (const path of ['run', 'handle-schedules']) {
      expect((await api('GET', `/payload-jobs/${path}`, undefined, { headers: { authorization } })).status).toBe(401)
    }
    expect(await jobsLeft()).toBe(before)
  })

  it('refuses everyone while the secret is missing or short', async () => {
    for (const secret of [undefined, '', 'short']) {
      vi.stubEnv('CRON_SECRET', secret)
      for (const sent of ['Bearer ', 'Bearer undefined', `Bearer ${secret}`]) expect((await start('clear-old-logs', sent)).status).toBe(401)
    }
  })

  it('refuses signed-in students and staff', async () => {
    const student = await signIn((await newAccount(payload)).email)
    const admin = await signIn((await newStaff(payload, 'admin')).email, undefined, 'users')
    for (const { cookie } of [student, admin]) {
      expect(cookie).not.toBe('')
      expect((await api('POST', '/jobs/clear-old-logs', undefined, { cookie })).status).toBe(401)
      expect((await api('GET', '/payload-jobs/run', undefined, { cookie })).status).toBe(401)
      expect((await api('GET', '/payload-jobs', undefined, { cookie })).status).toBe(403)
    }
  })

  it('knows only its own jobs', async () => {
    for (const task of ['nothing', 'inline', '__proto__']) expect((await start(task)).status).toBe(404)
    expect((await api('GET', '/payload-jobs/run', undefined, { headers: { authorization: `Bearer ${SECRET}` } })).status).toBe(200)
  })
})

it('vercel.json starts every job once, at Irish time, and runs the queue', () => {
  const { schedules } = JSON.parse(readFileSync('vercel.json', 'utf8')) as { schedules: Record<string, Record<string, string>> }
  const { 'run-queued-jobs': queue, ...jobs } = schedules
  expect(queue).toMatchObject({ path: '/api/payload-jobs/run', requestMethod: 'GET' })
  expect(Object.values(jobs).map((s) => s.path).sort()).toEqual(payload.config.jobs.tasks!.filter((t) => t.slug !== 'send-email').map((t) => `/api/jobs/${t.slug}`).sort()) // the queue sends waiting emails
  for (const s of Object.values(jobs)) expect(s.timezone).toBe('Europe/Dublin')
})

it('clear-old-logs removes only what is past its time, and finished jobs leave no row', async () => {
  const account = uid()
  const before = await jobsLeft()
  await query(`INSERT INTO form_rate VALUES ('old-${account}', now() - interval '25 hours', 1), ('new-${account}', now() - interval '23 hours', 1)`)
  await query(`INSERT INTO signin_log (account_id, at, success) VALUES ($1, now() - interval '13 months', true), ($1, now() - interval '11 months', false)`, [account])
  const res = await start('clear-old-logs')
  expect([res.status, res.json]).toEqual([200, { status: 'success' }])
  expect(await query(`SELECT key_hash FROM form_rate WHERE key_hash LIKE $1`, [`%${account}`])).toEqual([{ key_hash: `new-${account}` }])
  expect(await query('SELECT success FROM signin_log WHERE account_id = $1', [account])).toEqual([{ success: false }])
  expect(await jobsLeft()).toBe(before)
})

it('unconfirmed-accounts deletes only students unconfirmed for 30 days, with their sign-in tries', async () => {
  const make = async (days: number, more: object) => {
    const made = await newAccount(payload, more)
    await query(`UPDATE accounts SET created_at = now() - make_interval(days => $2) WHERE id = $1`, [made.id, days])
    await query('INSERT INTO signin_log (account_id, success) VALUES ($1, false)', [made.id])
    return made
  }
  const old = await make(31, { _verified: false })
  const kept = [
    await make(29, { _verified: false }),
    await make(400, { _verified: true }),
    await make(31, { _verified: false, kind: 'company' }),
  ]
  expect((await start('unconfirmed-accounts')).status).toBe(200)
  expect(await row(payload, old.email)).toBeUndefined()
  expect(await query('SELECT 1 FROM signin_log WHERE account_id = $1', [old.id])).toEqual([])
  for (const { email, id } of kept) {
    expect(await row(payload, email)).toBeDefined()
    expect((await query('SELECT 1 FROM signin_log WHERE account_id = $1', [id])).length).toBeGreaterThan(0)
  }
})

// Payload copies the text of what a job throws, and logs the whole job beside it, earlier tries too.
it('a job that fails twice on a query is logged without the values of the query', async () => {
  const person = `${uid()}@test.invalid`
  const { drizzle } = payload.db as unknown as PostgresAdapter
  const execute = drizzle.execute.bind(drizzle)
  const broken = vi.spyOn(drizzle, 'execute').mockImplementation((() => execute(sql`SELECT ${person}::uuid`)) as never)
  const lines = await logOf(payload, async () => {
    expect((await start('clear-old-logs')).status).toBe(500)
    await query(`UPDATE payload_jobs SET wait_until = NULL WHERE task_slug = 'clear-old-logs'`)
    await api('GET', '/payload-jobs/run', undefined, { headers: { authorization: `Bearer ${SECRET}` } })
  })
  broken.mockRestore()
  await query(`DELETE FROM payload_jobs WHERE task_slug = 'clear-old-logs'`)
  const failed = lines.filter((line) => line.includes('Error running task'))
  expect(failed).toHaveLength(2)
  for (const line of failed) for (const part of ['Failed query', 'clear-old-logs', 'runJobs']) expect(line).toContain(part) // still says what and where
  expect(lines.join()).not.toContain(person)
})

// A finished job leaves no row, so this line is the only place that says how much went.
it('every clean-up logs how many it removed on one line, also when that is none, and nothing else', async () => {
  const jobs = ['clear-old-logs', 'delete-old-leads', 'delete-old-papers', 'delete-old-cases', 'unused-accounts', 'empty-companies', 'unconfirmed-accounts', 'orphan-files']
  const months = (n: number) => new Date(Date.now() - n * 31 * 86_400_000).toISOString()
  const info = vi.spyOn(payload.logger, 'info')
  const night = async () => {
    info.mockClear()
    for (const job of jobs) expect((await start(job)).status, job).toBe(200)
    return info.mock.calls.map(([line]) => line as unknown).filter((line) => typeof line === 'string' && line.startsWith('clean-up finished'))
  }
  ;(payload.email as { name: string }).name = 'fake' // with no adapter the unused-accounts job does nothing
  try {
    await clean(payload)
    await night() // what other test files left

    await query(`INSERT INTO form_rate SELECT 'count-' || g, now() - interval '2 days', 1 FROM generate_series(1, 4) g`)
    await query(`INSERT INTO signin_log (at, success) SELECT now() - interval '3 years', false FROM generate_series(1, 3) g`)
    await query(`INSERT INTO document_access_log (document_id, student_id, action, at) SELECT gen_random_uuid(), gen_random_uuid(), 'delete', now() - interval '3 years' FROM generate_series(1, 2) g`)
    await query(`INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) SELECT 'Retention count', 'c', 'count@test.invalid', 'Other', now() - interval '3 years' FROM generate_series(1, 2) g`)
    await query(`INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash, created_at) VALUES ($1, '5', true, $1, now() - interval '3 years')`, [`${uid()}@test.invalid`])
    const [{ id: company }] = await query(`INSERT INTO companies (name) VALUES ('Retention count') RETURNING id`)
    await query(`INSERT INTO company_members (company_id, member_role, invite_email, invite_token_hash, invite_expires_at) VALUES ($1, 'member', $2, $2, now() - interval '9 days')`, [company, `${uid()}@test.invalid`])
    for (const closed of [months(14), months(14)]) await newCase(payload, { closed })
    await newCase(payload, { closed: months(80), papersDeleted: months(60) })
    await newPerson(payload, { lastSignin: months(30) }) // to warn
    for (const deleteAfter of [months(1), months(1)]) await newPerson(payload, { lastSignin: months(30), warned: months(2), deleteAfter })
    await query(`INSERT INTO companies (name, empty_since) SELECT 'Retention count ' || g, now() - interval '2 years' FROM generate_series(1, 3) g`)
    // Three sign-in tries of one person: the count is people, not log lines.
    const { id: unconfirmed } = await newPerson(payload, { verified: false, created: months(2) })
    await query('INSERT INTO signin_log (account_id, success) SELECT $1, false FROM generate_series(1, 3)', [unconfirmed])
    objects.set(`docs/${uid()}/${uid()}.pdf`, { body: Buffer.from('%PDF-'), type: 'application/pdf', tags: {}, modified: new Date(Date.now() - 25 * 3600_000) })

    expect(await night()).toEqual([
      'clean-up finished: clear-old-logs {"formCounters":4,"signinLog":3,"fileLog":2}',
      'clean-up finished: delete-old-leads {"expiredInvites":1}',
      'clean-up finished: delete-old-leads {"quoteRequests":2,"signups":1}',
      'clean-up finished: delete-old-papers {"papers":2}',
      'clean-up finished: delete-old-cases {"cases":1}',
      'clean-up finished: unused-accounts {"warnings":1,"unusedAccounts":2}',
      'clean-up finished: empty-companies {"companies":3}',
      'clean-up finished: unconfirmed-accounts {"unconfirmed":1}',
      'clean-up finished: orphan-files {"files":1}',
    ])
    expect(await night()).toEqual([
      'clean-up finished: clear-old-logs {"formCounters":0,"signinLog":0,"fileLog":0}',
      'clean-up finished: delete-old-leads {"expiredInvites":0}',
      'clean-up finished: delete-old-leads {"quoteRequests":0,"signups":0}',
      'clean-up finished: delete-old-papers {"papers":0}',
      'clean-up finished: delete-old-cases {"cases":0}',
      'clean-up finished: unused-accounts {"warnings":0,"unusedAccounts":0}',
      'clean-up finished: empty-companies {"companies":0}',
      'clean-up finished: unconfirmed-accounts {"unconfirmed":0}',
      'clean-up finished: orphan-files {"files":0}',
    ])
  } finally {
    info.mockRestore()
    noAdapter(payload)
    await clean(payload)
  }
})

describe('overdue facts', () => {
  const LONG_AGO = '1990-01-05T12:00:00.000Z' // so these sort first whatever else the database holds

  it('emails active Editors the published ones, oldest first, with names made safe', async () => {
    const editor = await newStaff(payload, 'editor')
    const gone = await newStaff(payload, 'editor')
    const admin = await newStaff(payload, 'admin')
    await query(`BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE id = '${gone.id}'; COMMIT`)
    const key = uid()
    const second = await publish(payload, 'guide-pages', { title: `second <b>${key}`, checkedOn: '1990-02-05T12:00:00.000Z' })
    const first = await publish(payload, 'offerings', { checkedOn: LONG_AGO })
    const draft = await op(payload, 'create', 'guide-pages', { title: `draft ${key}`, slug: `d-${key}`, checkedOn: LONG_AGO }, { draft: true })
    const fresh = await publish(payload, 'partners')

    expect((await start('overdue-facts-email')).status).toBe(200)
    expect(mail).toHaveLength(1)
    const { to, html, subject } = mail[0]
    expect(to).toContain(editor.email)
    expect(to).not.toContain(gone.email)
    expect(to).not.toContain(admin.email)
    expect(subject).toMatch(/need(s)? checking$/)
    expect(html).toContain(`second &#60;b&#62;${key}`)
    expect(html).toContain('>MSc Data</a> (offerings), due 5 Jul 1990')
    expect(html.indexOf(first.id)).toBeLessThan(html.indexOf(second.id))
    expect(html.indexOf(first.id)).toBeGreaterThan(0)
    expect(html).not.toContain(draft.id)
    expect(html).not.toContain(fresh.id)
    for (const { id } of [first, second]) {
      const slug = id === first.id ? 'offerings' : 'guide-pages'
      await op(payload, 'update', slug, { checkedOn: new Date().toISOString(), _status: 'published' }, { id })
    }
    expect((await overdueFacts(payload)).facts.map((f) => f.id)).not.toContain(first.id)
  })

  it('leaves out every fact of an archived college, and the intakes of an archived course', async () => {
    const at = { checkedOn: LONG_AGO }
    const [live, gone] = [await publish(payload, 'partners', at), await publish(payload, 'partners', at)]
    const facts = async (partner: string) => {
      const course = await publish(payload, 'courses', { partner, ...at })
      const campus = await publish(payload, 'campuses', { partner, ...at })
      const offering = await publish(payload, 'offerings', { course: course.id, campus: campus.id, ...at })
      const scholarship = await publish(payload, 'scholarships', { partner, ...at })
      return [course, campus, offering, scholarship].map((d) => d.id)
    }
    const [shown, hidden] = [await facts(live.id), await facts(gone.id)]
    const ofNobody = await publish(payload, 'scholarships', { giver: 'government', partner: null, ...at })
    const before = (await overdueFacts(payload)).total
    await op(payload, 'update', 'partners', { archivedAt: new Date().toISOString(), _status: 'published' }, { id: gone.id })
    const after = await overdueFacts(payload)
    expect(before - after.total).toBe(5)
    expect((await start('overdue-facts-email')).status).toBe(200)
    for (const id of [live.id, ...shown, ofNobody.id]) expect(mail[0].html).toContain(id)
    for (const id of [gone.id, ...hidden]) expect(mail[0].html).not.toContain(id)
    await op(payload, 'update', 'courses', { archivedAt: new Date().toISOString(), _status: 'published' }, { id: shown[0] })
    const ids = (await overdueFacts(payload)).facts.map((f) => f.id)
    expect(ids).not.toContain(shown[0])
    expect(ids).not.toContain(shown[2])
    expect(ids).toContain(shown[1])
    await query(`UPDATE partners SET review_due = NULL; UPDATE campuses SET review_due = NULL; UPDATE courses SET review_due = NULL; UPDATE offerings SET review_due = NULL; UPDATE scholarships SET review_due = NULL`)
  })

  it('a failed email answers 500, keeps no address in the job, and is sent by the queue run later', async () => {
    const { email } = await newStaff(payload, 'editor')
    const { id } = await publish(payload, 'guide-pages', { checkedOn: LONG_AGO })
    const working = payload.sendEmail
    payload.sendEmail = async () => {
      throw new Error(`refused ${email}`)
    }
    expect((await start('overdue-facts-email')).status).toBe(500)
    payload.sendEmail = working
    const [job] = await query(`SELECT j.*, l.error AS why FROM payload_jobs j JOIN payload_jobs_log l ON l._parent_id = j.id WHERE j.task_slug = 'overdue-facts-email'`)
    expect(JSON.stringify(job)).toContain('could not be sent')
    expect(JSON.stringify(job)).not.toContain('@')
    expect(mail).toEqual([])
    await api('GET', '/payload-jobs/run', undefined, { headers: { authorization: `Bearer ${SECRET}` } })
    expect(mail).toHaveLength(1)
    await op(payload, 'update', 'guide-pages', { checkedOn: new Date().toISOString(), _status: 'published' }, { id })
  })
})
