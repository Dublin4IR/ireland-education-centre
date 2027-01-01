import { drizzle } from '@payloadcms/db-postgres/drizzle/node-postgres'
import { PgDialect } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { SQL } from '@payloadcms/db-postgres/drizzle'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { emailService, realEmail } from './emailService.helpers'
import { newAccount } from './accounts.helpers'
import { payloadInstance } from './helpers'
import { KINDS, type Ids, type Kind } from '../src/email/kinds'
import { mail } from '../src/email/mail'
import { usedToday } from '../src/email/resend'

let payload: Payload
beforeAll(async () => { payload = await payloadInstance(); payload.logger.level = 'silent' })
afterAll(() => payload.destroy())

it('what each email reads stays within 15 pages and 100 ms, on 5,000 students, 20,000 applications, 50,000 times and 20,000 sign-ups', async () => {
  const c = await payload.db.pool.connect()
  const TABLES = ['users', 'accounts', 'applications', 'consultation_slots', 'signups', 'form_rate']
  try {
    await c.query('BEGIN')
    for (const t of TABLES) await c.query(`CREATE TEMP TABLE ${t} (LIKE public.${t} INCLUDING ALL) ON COMMIT DROP`)
    await c.query(`INSERT INTO users (name, role, email) SELECT 'p', CASE WHEN g < 5 THEN 'admin' ELSE 'adviser' END::enum_users_role, 'perf-' || g || '@test.invalid' FROM generate_series(1, 50) g`)
    await c.query(`INSERT INTO accounts (kind, name, email, _verified) SELECT 'student', 'p', 'perf-' || g || '@test.invalid', true FROM generate_series(1, 5000) g`)
    await c.query(`
      INSERT INTO applications (student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, status, submitted_at)
      SELECT a.id, 'p', a.email, 'p', 'c', 'd', 1, 2030, 'sent_to_iec', now() FROM accounts a, generate_series(1, 4)`)
    await c.query(`
      INSERT INTO consultation_slots (adviser_id, starts_at, meet_link, booked_by_id, cancelled_at)
      SELECT u.id, now() + g * interval '1 hour', 'https://meet.google.com/abc-defg-hij', (SELECT id FROM accounts LIMIT 1), CASE WHEN g % 2 = 0 THEN now() END FROM users u, generate_series(1, 1000) g`)
    await c.query(`INSERT INTO signups (email, pillar, is_adult, marketing_consent, unsubscribe_token_hash) SELECT 'perf-' || g || '@test.invalid', '5', true, false, md5(g::text) FROM generate_series(1, 20000) g`)
    await c.query(`INSERT INTO form_rate SELECT md5(g::text), date_trunc('hour', now()), 1 FROM generate_series(1, 20000) g`)
    for (const t of TABLES) await c.query(`ANALYZE ${t}`)
    const one = async (text: string) => (await c.query(text)).rows[0] as Ids
    const slot = (closed: boolean) => one(`SELECT id AS time, booked_by_id AS student, adviser_id AS adviser FROM consultation_slots WHERE cancelled_at IS ${closed ? 'NOT ' : ''}NULL LIMIT 1`)
    const [booked, closed, application, signup] = [await slot(false), await slot(true), await one('SELECT id, status FROM applications LIMIT 1'), await one('SELECT id FROM signups LIMIT 1')]
    const sides = ({ time, student, adviser }: Ids): Ids[] => [{ time, student }, { time, adviser }]
    const cases: [Kind, Ids][] = [
      ['somethingChanged', application], ['applicationWaits', { id: application.id }], ['confirmSignup', signup],
      ...(['slotBooked', 'bookedForYou', 'consultationChanged'] as const).flatMap((k) => sides(booked).map((ids): [Kind, Ids] => [k, ids])),
      ...(['bookingCancelled', 'cancelledForYou', 'slotWithdrawn'] as const).flatMap((k) => sides(closed).map((ids): [Kind, Ids] => [k, ids])),
    ]
    let pages = 0
    const real = drizzle({ client: c })
    const execute = async (query: SQL) => {
      const { sql: text, params } = new PgDialect().sqlToQuery(query)
      const plan = (await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, params)).rows[0]['QUERY PLAN'][0].Plan
      for (const key of ['Shared Hit Blocks', 'Shared Read Blocks', 'Local Hit Blocks', 'Local Read Blocks']) pages += plan[key]
      return real.execute(query)
    }
    const asked = { secret: payload.secret, db: { drizzle: { execute } } } as unknown as Payload
    for (const [kind, ids] of cases) {
      pages = 0; const started = performance.now(); expect(await KINDS[kind](asked, ids), kind).not.toBeNull()
      expect(performance.now() - started, kind).toBeLessThan(100); expect(pages, `${kind} ${Object.keys(ids)}`).toBeLessThanOrEqual(15)
    }
    pages = 0; await usedToday(asked); expect(pages).toBeLessThanOrEqual(5)
  } finally {
    await c.query('ROLLBACK'); c.release()
  }
})

it('an email costs 6 queries when the service says how many are used, a notice 7, and never more', async () => {
  const s = await emailService(payload); await s.reset(); s.used = 10
  const { id } = (await newAccount(payload, { email: realEmail() })) as { id: string }
  const [signup] = await s.q(`INSERT INTO signups (email, pillar, is_adult, marketing_consent, unsubscribe_token_hash) VALUES ($1, '5', true, false, $1) RETURNING id`, [realEmail()])
  const pg = (await import('pg')).default; const real = pg.Client.prototype.query; let n = 0
  const count = async (kind: Kind, ids: Ids) => {
    n = 0; pg.Client.prototype.query = function (this: unknown, ...a: unknown[]) { n++; return (real as never as (...x: unknown[]) => unknown).apply(this, a) } as never
    try { return [await mail(payload, kind, ids), n] } finally { pg.Client.prototype.query = real }
  }
  expect(await count('alreadyRegistered', { id })).toEqual(['sent', 6]); expect(await count('confirmSignup', signup)).toEqual(['sent', 7])
  s.used = 80; await mail(payload, 'alreadyRegistered', { id }); const [answer, queries] = await count('confirmSignup', signup); expect(answer).toBe('waiting'); expect(queries).toBeLessThanOrEqual(7)
  await s.reset(); s.stop(); s.off()
})
