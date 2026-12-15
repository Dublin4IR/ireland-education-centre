import type { Payload } from 'payload'
import { readFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { overdueFacts } from '../src/jobs/overdueFacts'
import { api, fakeMail, newAccount, row, signIn } from './accounts.helpers'
import { op, publish, uid } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'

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
  expect(Object.values(jobs).map((s) => s.path).sort()).toEqual(payload.config.jobs.tasks!.map((t) => `/api/jobs/${t.slug}`).sort())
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
