import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, newAccount, settle, waiting, PASSWORD } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { ago, clean, newCase, newPerson, noAdapter, overCap, q, quiet, refuseWrites, workingMail } from './retention.helpers'
import { CLEAN_UPS, runCleanUp, type CleanUp } from '../src/jobs/stopped'
import type { Counts } from '../src/jobs/due'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

const SECRET = 'fake-cron-secret-1234'
let payload: Payload
let mail: ReturnType<typeof workingMail>
let admin: Browser
let adminUser: { id: string; email: string }
const browsers: Record<string, Browser> = {}
beforeAll(async () => {
  payload = await payloadInstance()
  quiet(payload)
  vi.stubEnv('CRON_SECRET', SECRET)
  const enrolled = async (role: Parameters<typeof newStaff>[1]) => {
    const user = await newStaff(payload, role)
    const b = new Browser()
    await b.enrol(user.email)
    return { b, user }
  }
  const made = await enrolled('admin')
  admin = made.b
  adminUser = made.user as never
  for (const role of ['sales', 'adviser', 'editor', 'builder', 'teacher', 'fineanswer'] as const) browsers[role] = (await enrolled(role)).b
  browsers['admin without 2-step'] = new Browser()
  await browsers['admin without 2-step'].login((await newStaff(payload, 'admin')).email)
  for (const kind of ['student', 'company'] as const) {
    browsers[kind] = new Browser()
    const s = await newAccount(payload, { name: 'Retention Caller' })
    if (kind === 'company') await q(payload, `UPDATE accounts SET kind = 'company', date_of_birth = NULL WHERE id = $1`, [s.id])
    expect((await browsers[kind].send('POST', '/accounts/login', { email: s.email, password: PASSWORD })).status).toBe(200)
  }
  browsers.visitor = new Browser()
})
beforeEach(async () => {
  mail = workingMail(payload)
  await clean(payload)
})
afterAll(async () => {
  await clean(payload)
  vi.unstubAllEnvs()
  noAdapter(payload)
  await payload.destroy()
})

const start = (job: string) => api('POST', `/jobs/${job}`, undefined, { headers: { authorization: `Bearer ${SECRET}` } } as never)
const count = async (table: string, where = 'true') => (await q(payload, `SELECT count(*)::int AS n FROM ${table} WHERE ${where}`))[0].n as number
const waitingRuns = () => q(payload, 'SELECT id, job, counts, total, confirmed_by, confirmed_at FROM stopped_runs WHERE confirmed_at IS NULL ORDER BY job')
const confirm = (who: Browser, run: unknown, number: unknown) => who.send('POST', '/stopped-runs/confirm', { run, number })

// More rows due than the cap allows, made in one statement each. Answers how many, and how to count what is left of them.
const fill: Record<CleanUp, (extra?: number) => Promise<{ n: number; left: () => Promise<number> }>> = {
  'delete-old-papers': async () => cases('13 months', null),
  'delete-old-cases': async () => cases('73 months', '2021-01-01'),
  'delete-old-leads': async () => {
    const n = await overCap(payload, 'quote_requests')
    await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) SELECT 'Retention over', 'c', 'over@test.invalid', 'Other', now() - interval '3 years' FROM generate_series(1, $1::int)`, [n])
    return { n, left: () => count('quote_requests', `company_name = 'Retention over'`) }
  },
  'unused-accounts': async () => people(true),
  'empty-companies': async () => {
    const n = await overCap(payload, 'companies')
    await q(payload, `INSERT INTO companies (name, empty_since) SELECT 'Retention over ' || g, now() - interval '2 years' FROM generate_series(1, $1::int) g`, [n])
    return { n, left: () => count('companies', `name LIKE 'Retention over %'`) }
  },
}
const cases = async (closed: string, papersDeleted: string | null) => {
  const n = await overCap(payload, 'applications')
  await q(
    payload,
    `INSERT INTO applications (student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, status, submitted_at, closed_at, outcome, answers, papers_deleted_at)
     SELECT 'Retention Test', 'over@test.invalid', 'P', 'C', 'K', 9, 2020, 'enrolled', now() - $2::interval, now() - $2::interval, 'enrolled', '{"note":"x"}', $3 FROM generate_series(1, $1::int)`,
    [n, closed, papersDeleted],
  )
  return { n, left: () => count('applications', `student_name = 'Retention Test' AND answers IS NOT NULL`) }
}
const people = async (warned: boolean) => {
  const n = await overCap(payload, 'accounts')
  await q(
    payload,
    `INSERT INTO accounts (kind, name, email, _verified, last_signin_at, dormant_warned_at) SELECT 'student', 'Retention Test', 'over-' || gen_random_uuid() || '@test.invalid', true, now() - interval '3 years', $2 FROM generate_series(1, $1::int)`,
    [n, warned ? await ago(payload, '60 days') : null],
  )
  return { n, left: () => count('accounts', `name = 'Retention Test'`) }
}

describe('a run over the cap', () => {
  for (const job of Object.keys(CLEAN_UPS) as CleanUp[]) {
    it(`${job}: deletes nothing, tells every active Admin the counts, fails, waits on the screen, and goes through once an Admin allows it`, async () => {
      const gone = await newStaff(payload, 'admin')
      await q(payload, `BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE id = '${gone.id}'; COMMIT`)
      const { n, left } = await fill[job]()
      expect((await start(job)).status).toBe(500)
      expect(await left()).toBe(n)
      const told = mail.filter((m) => /paused/.test(m.subject))
      expect(told).toHaveLength(1)
      expect(told[0].to).toContain(adminUser.email)
      expect(told[0].to).not.toContain(gone.email)
      expect(told[0].html).toContain(`${n} due`)
      expect(told[0].html).toContain('/admin/stopped-runs')
      expect(told[0].html).not.toMatch(/over@|Retention/)
      const [run, ...others] = await waitingRuns()
      expect(others).toEqual([])
      expect(run).toMatchObject({ job, total: n, confirmed_by: null })
      expect(JSON.stringify(run)).not.toMatch(/@|Retention/)

      // The next night stops again: still one row waiting, never a pile.
      expect((await start(job)).status).toBe(500)
      expect(await waitingRuns()).toHaveLength(1)

      const res = await confirm(admin, String(run.id), String(n)) // as the form sends it: text
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.message).toContain(`: ${n}`)
      expect(await left()).toBe(0)
      expect(await q(payload, 'SELECT job, total, confirmed_by, confirmed_at IS NOT NULL AS at FROM stopped_runs')).toEqual([{ job, total: n, confirmed_by: adminUser.id, at: true }])
      expect((await start(job)).status).toBe(200) // and the next night is an ordinary one
    }, 180_000)
  }

  it('warnings are held to the cap as well: nobody is emailed', async () => {
    const { n } = await people(false)
    await expect(runCleanUp(payload, 'unused-accounts')).rejects.toThrow(/Nothing was deleted/)
    expect(mail.every((m) => /paused/.test(m.subject))).toBe(true)
    expect(await count('accounts', `name = 'Retention Test' AND dormant_warned_at IS NOT NULL`)).toBe(0)
    expect((await waitingRuns())[0]).toMatchObject({ job: 'unused-accounts', total: n, counts: { warnings: { found: n }, unusedAccounts: { found: 0 } } })
  })

  it('exactly at the cap runs; one more stops', async () => {
    const add = (n: number) => q(payload, `INSERT INTO companies (name, empty_since) SELECT 'Retention at ' || gen_random_uuid(), now() - interval '2 years' FROM generate_series(1, $1::int)`, [n])
    // Below 500 companies the cap is 50, above it a tenth of them.
    const others = await count('companies')
    const at = Math.max(50, Math.floor(others / 9))
    await add(at)
    expect(await runCleanUp(payload, 'empty-companies')).toEqual({ companies: at })
    await add(at + 1)
    await expect(runCleanUp(payload, 'empty-companies')).rejects.toThrow()
    expect(await count('companies', `name LIKE 'Retention at %'`)).toBe(at + 1)
  }, 180_000)

  it('a waiting run disappears when a later night goes through by itself', async () => {
    const { n } = await fill['empty-companies']()
    await start('empty-companies')
    await q(payload, `UPDATE companies SET empty_since = NULL WHERE id IN (SELECT id FROM companies WHERE name LIKE 'Retention over %' LIMIT $1)`, [n - 1])
    expect((await start('empty-companies')).status).toBe(200)
    expect(await waitingRuns()).toEqual([])
  })

  it('still fails and still waits when the email cannot be sent', async () => {
    await fill['empty-companies']()
    payload.sendEmail = (async () => { throw new Error('down') }) as never
    expect((await start('empty-companies')).status).toBe(500)
    expect(await waitingRuns()).toHaveLength(1)
  })
})

describe('allowing a stopped run', () => {
  const stop = async (job: CleanUp = 'empty-companies') => {
    const made = await fill[job]()
    await runCleanUp(payload, job).catch(() => undefined)
    return { ...made, id: Number((await waitingRuns()).find((r) => r.job === job).id) }
  }

  it('every other role, Admin without 2-step, students, company people and visitors are refused, and nothing is used up', async () => {
    const { n, left, id } = await stop()
    for (const [who, browser] of Object.entries(browsers)) expect([who, (await confirm(browser, id, n)).status]).toEqual([who, who === 'visitor' ? 401 : 403])
    expect(await left()).toBe(n)
    expect(await waitingRuns()).toHaveLength(1)
  })

  it('a wrong number or hostile input is refused without using it up; the right one still works after', async () => {
    const { n, left, id } = await stop()
    for (const number of [n - 1, n + 1, 0, -n, `${n}.0`, `${n}; DROP TABLE accounts`, '', ' ', null, true, [n], { n }, 1e21, 99999999999, '9'.repeat(400), undefined]) expect([number, (await confirm(admin, id, number)).status]).toEqual([number, 400])
    for (const run of [`${id} OR 1=1`, null, [id], {}, 1.5]) expect([run, (await confirm(admin, run, n)).status]).toEqual([run, 400])
    expect((await confirm(admin, 999999999999999, n)).status).toBe(409)
    expect(await left()).toBe(n)
    expect((await confirm(admin, id, n)).status).toBe(200)
    expect(await left()).toBe(0)
  }, 120_000)

  it('works once: a second try is refused, and of two at the same moment one gets it', async () => {
    const { n, id } = await stop()
    const answers = await Promise.all([confirm(admin, id, n), confirm(admin, id, n)])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    const again = await fill['empty-companies']()
    expect((await confirm(admin, id, n)).status).toBe(409)
    expect(await again.left()).toBe(again.n)
  }, 120_000)

  it('is for that job only: whatever else the request says, the job is the one of the stopped run', async () => {
    const companies = await stop()
    const leads = await stop('delete-old-leads')
    const res = await admin.send('POST', '/stopped-runs/confirm', { run: companies.id, number: companies.n, job: 'delete-old-leads', counts: { quoteRequests: { found: 1e9 } } })
    expect(res.status).toBe(200)
    expect(await companies.left()).toBe(0)
    expect(await leads.left()).toBe(leads.n)
    expect((await waitingRuns()).map((r) => r.job)).toEqual(['delete-old-leads'])
    // The number of one run does not open another.
    if (companies.n !== leads.n) expect((await confirm(admin, leads.id, companies.n)).status).toBe(400)
  }, 120_000)

  it('stops again when more is due by now, deletes nothing, and shows the new number', async () => {
    const { n, left, id } = await stop()
    await q(payload, `INSERT INTO companies (name, empty_since) VALUES ('Retention over extra', now() - interval '2 years')`)
    const res = await confirm(admin, id, n)
    expect(res.status).toBe(409)
    expect(res.body.errors[0].message).toContain('More rows are due now')
    expect(await left()).toBe(n + 1)
    const [next] = await waitingRuns()
    expect(next).toMatchObject({ job: 'empty-companies', total: n + 1 })
    expect(Number(next.id)).not.toBe(id)
    expect((await confirm(admin, id, n + 1)).status).toBe(409) // the used one stays used
    expect((await confirm(admin, Number(next.id), n + 1)).status).toBe(200)
  }, 120_000)

  it('counts each kind by itself: fewer of one does not make room for more of the other', async () => {
    const allowed: Counts = { quoteRequests: { found: 3, limit: 50, rows: 3 }, signups: { found: 1, limit: 50, rows: 1 } }
    await q(payload, `INSERT INTO signups (email, pillar, is_adult, unsubscribe_token_hash, created_at) SELECT 'ret-' || g || '@test.invalid', '5', true, 'ret-' || g, now() - interval '3 years' FROM generate_series(1, 2) g`)
    await expect(runCleanUp(payload, 'delete-old-leads', allowed)).rejects.toThrow(/Nothing was deleted/)
    expect(await count('signups', `email LIKE 'ret-%'`)).toBe(2)
  })

  it('a row that fails does not hold back the rest; the answer is a plain error and the number is used up', async () => {
    const { n, left, id } = await stop()
    const bad = (await q(payload, `SELECT id FROM companies WHERE name LIKE 'Retention over %' LIMIT 1`))[0].id
    const res = await refuseWrites(payload, 'companies', bad, () => confirm(admin, id, n))
    expect(res.status).toBe(500)
    expect(res.body.errors[0].message).toBe('The run did not finish. What was not deleted is tried again tonight.')
    expect(await left()).toBe(1)
    expect((await start('empty-companies')).status).toBe(200) // the next night does the rest, also after a run that was cut off
    expect(await left()).toBe(0)
  }, 120_000)
})

it('students cannot set the warning dates, and get no way to the stopped runs through Payload', async () => {
  const s = await newAccount(payload, { name: 'Retention Test' })
  const student = new Browser()
  await student.send('POST', '/accounts/login', { email: s.email, password: PASSWORD })
  await student.send('PATCH', `/accounts/${s.id}`, { dormantDeleteAfter: '2020-01-01T00:00:00.000Z', dormantWarnedAt: '2020-01-01T00:00:00.000Z' })
  await settle()
  expect(await q(payload, 'SELECT dormant_warned_at, dormant_delete_after FROM accounts WHERE id = $1', [s.id])).toEqual([{ dormant_warned_at: null, dormant_delete_after: null }])
  for (const path of ['/stopped-runs', '/stopped_runs', '/stopped-runs/confirm']) expect((await student.fetch('GET', path)).status).toBe(404)
  const [{ rls }] = await q(payload, `SELECT relrowsecurity AS rls FROM pg_class WHERE relname = 'stopped_runs'`)
  expect(rls).toBe(true)
})

describe('making a period shorter (guard 2)', () => {
  const PATH = '/globals/retention-settings'
  const now = async () => (await admin.send('GET', PATH)).body as Record<string, number>
  const save = (data: object) => admin.send('POST', PATH, data)
  const asked = (res: { body: { errors: { data: { errors: { path: string; message: string }[] } }[] } }) => res.body.errors[0].data.errors[0]
  const DEFAULTS = { tier1Months: 12, tier2Months: 72, leadsMonths: 12, unconfirmedAccountDays: 30, signinLogMonths: 12, dormantAccountMonths: 24, dormantWarningDays: 30, emptyCompanyMonths: 12 }
  const reset = () => payload.updateGlobal({ slug: 'retention-settings', data: DEFAULTS })
  beforeEach(async () => void (await reset()))
  afterAll(async () => void (await reset()))

  it('is refused without the number, with a wrong one and with 0; the refusal says the number; with it the save goes through', async () => {
    const closed = await ago(payload, '8 months')
    await newCase(payload, { closed })
    await newCase(payload, { closed })
    await newCase(payload, { closed: await ago(payload, '5 months') })
    const first = await save({ tier1Months: 7 })
    expect(first.status).toBe(400)
    expect(asked(first)).toMatchObject({ path: 'confirmRows', message: expect.stringContaining('type 2 here') })
    for (const confirmRows of [1, 3, 0, -2, null, 'two', 2.5]) expect([confirmRows, (await save({ tier1Months: 7, confirmRows })).status]).toEqual([confirmRows, 400])
    expect((await now()).tier1Months).toBe(12)
    const saved = await save({ tier1Months: 7, confirmRows: 2 })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    expect(await now()).toMatchObject({ tier1Months: 7, confirmRows: null }) // the box is empty again
    expect((await save({ tier1Months: 6 })).status).toBe(400) // and asks again
    // It is stored nowhere.
    expect((await q(payload, `SELECT column_name FROM information_schema.columns WHERE column_name LIKE '%confirm_rows%'`)).length).toBe(0)
  })

  it('every one of the periods asks', async () => {
    const periods = Object.keys(DEFAULTS)
    expect(Object.keys(await now()).filter((k) => /Months|Days/.test(k)).sort()).toEqual([...periods].sort())
    await newPerson(payload, { verified: false, created: await ago(payload, '20 days') })
    const p = await newPerson(payload, { lastSignin: await ago(payload, '30 months'), warned: await ago(payload, '20 days') })
    await q(payload, `INSERT INTO signin_log (account_id, at, success) VALUES ($1, now() - interval '8 months', true)`, [p.id])
    for (const [name, value] of Object.entries(DEFAULTS)) {
      const res = await save({ [name]: value - 1 })
      expect([name, res.status]).toEqual([name, 400])
      expect(asked(res).path).toBe('confirmRows')
    }
    // Exact numbers of the three that the test below leaves out.
    const n = async (data: object) => Number(asked(await save(data)).message.match(/type (\d+) here/)![1])
    expect(await n({ unconfirmedAccountDays: 19 })).toBe(await count('accounts', `kind = 'student' AND NOT _verified AND created_at < now() - interval '19 days'`))
    expect(await n({ unconfirmedAccountDays: 19 })).toBeGreaterThan(0)
    expect(await n({ signinLogMonths: 7 })).toBeGreaterThan(0)
    expect(await n({ dormantWarningDays: 19 })).toBe(1)
    await q(payload, 'DELETE FROM signin_log WHERE account_id = $1', [p.id])
  })

  it('asks for 0 too when nothing would go, and asks nothing when a period stays or gets longer', async () => {
    const res = await save({ emptyCompanyMonths: 3 })
    expect(asked(res).message).toContain('type 0 here')
    expect((await save({ emptyCompanyMonths: 3, confirmRows: 0 })).status).toBe(200)
    expect((await save({ emptyCompanyMonths: 24, tier2Months: 84 })).status).toBe(200)
    expect((await save({ emptyCompanyMonths: 24 })).status).toBe(200)
  })

  it('counts what each period deletes, together when several change, and names the warnings that would be sent', async () => {
    await newCase(payload, { closed: await ago(payload, '8 months') }) // 1 for tier 1
    await newCase(payload, { closed: await ago(payload, '30 months'), papersDeleted: '2024-01-01' }) // 1 for tier 2
    await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic, created_at) SELECT 'Retention', 'c', 'r@test.invalid', 'Other', now() - interval '5 months' FROM generate_series(1, 3)`)
    await q(payload, `INSERT INTO companies (name, empty_since) VALUES ('Retention e', now() - interval '5 months')`)
    await newPerson(payload, { lastSignin: await ago(payload, '14 months') })
    await newPerson(payload, { lastSignin: await ago(payload, '14 months'), warned: await ago(payload, '40 days') })
    const asks = async (data: object) => asked(await save(data)).message
    expect(await asks({ tier1Months: 6 })).toContain('type 1 here')
    expect(await asks({ tier2Months: 24 })).toContain('type 1 here')
    expect(await asks({ leadsMonths: 3 })).toContain('type 3 here')
    expect(await asks({ emptyCompanyMonths: 3 })).toContain('type 1 here')
    const accounts = await asks({ dormantAccountMonths: 12 })
    expect(accounts).toContain('type 1 here')
    expect(accounts).toContain('warning email to 1 unused account(s)')
    expect(await asks({ tier1Months: 6, tier2Months: 24, leadsMonths: 3, emptyCompanyMonths: 3 })).toContain('type 6 here')
    expect((await save({ tier1Months: 6, tier2Months: 24, leadsMonths: 3, emptyCompanyMonths: 3, confirmRows: 6 })).status).toBe(200)
  })

  it('the number is the one the next run deletes', async () => {
    for (const months of [7, 8, 9]) await newCase(payload, { closed: await ago(payload, `${months} months`, -1) })
    expect((await save({ tier1Months: 8, confirmRows: 2 })).status).toBe(200)
    expect(await runCleanUp(payload, 'delete-old-papers')).toEqual({ papers: 2 })
  })

  const row = async () => {
    const [r] = await q(payload, 'SELECT tier1_months, leads_months FROM retention_settings')
    return { tier1: Number(r.tier1_months), leads: Number(r.leads_months) }
  }
  const versions = async (n: number) =>
    ((await admin.send('GET', `${PATH}/versions?limit=${n}&sort=-createdAt`)).body as { docs: { id: string; version: Record<string, number> }[] }).docs

  it('asking for only some fields back does not get around it (REST)', async () => {
    await newCase(payload, { closed: await ago(payload, '8 months') })
    for (const more of ['select[leadsMonths]=true', 'select[tier1Months]=false', 'select[confirmRows]=true', 'select[tier1Months]=true', 'select[nothing]=true', 'select=', 'depth=0&draft=true', 'autosave=true']) {
      for (const data of [{ tier1Months: 6 }, { tier1Months: 6, confirmRows: 7 }]) {
        const res = await admin.send('POST', `${PATH}?${more}`, data)
        expect([more, res.status, await row()]).toEqual([more, 400, { tier1: 12, leads: 12 }])
      }
    }
    expect((await admin.send('POST', `${PATH}?select[leadsMonths]=true`, { tier1Months: 6, confirmRows: 1 })).status).toBe(200)
    expect(await row()).toEqual({ tier1: 6, leads: 12 })
  })

  it('a save that asks for some fields back still stores a whole version, and restoring it is held to the rule', async () => {
    const periods = { ...DEFAULTS, tier1Months: 20, leadsMonths: 20 }
    expect((await admin.send('POST', `${PATH}?select[leadsMonths]=true`, periods)).status).toBe(200)
    const [version] = await versions(1)
    expect(version.version).toMatchObject(periods)
    await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 30 } })
    expect((await admin.send('POST', `${PATH}/versions/${version.id}`)).status).toBe(400)
    expect(await row()).toEqual({ tier1: 30, leads: 20 })
    // As an older version stored without that field would be: the database filled in the default, 12.
    await q(payload, 'UPDATE _retention_settings_v SET version_tier1_months = DEFAULT WHERE id = $1', [version.id])
    expect((await admin.send('POST', `${PATH}/versions/${version.id}`)).status).toBe(400)
    expect(await row()).toEqual({ tier1: 30, leads: 20 })
  })

  it('counts a case that both shorter tiers reach in the same night twice: its papers, then its record', async () => {
    const c = await newCase(payload, { closed: await ago(payload, '30 months') })
    await newCase(payload, { closed: await ago(payload, '8 months') })
    await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 40 } })
    expect(asked(await save({ tier2Months: 41 })).message).toContain('type 0 here')
    expect(asked(await save({ tier1Months: 7, tier2Months: 24 })).message).toContain('type 3 here')
    expect((await save({ tier1Months: 7, tier2Months: 24, confirmRows: 3 })).status).toBe(200)
    expect(await runCleanUp(payload, 'delete-old-papers')).toEqual({ papers: 2 })
    expect(await runCleanUp(payload, 'delete-old-cases')).toEqual({ cases: 1 })
    expect(await count('applications', `id = '${c.id}'`)).toBe(0)
  })

  it('a stored period that cannot be read refuses the save', async () => {
    await q(payload, `UPDATE retention_settings SET signin_log_months = 'NaN'`)
    expect((await save({ leadsMonths: 24, signinLogMonths: 12 })).status).toBe(500)
    expect((await row()).leads).toBe(12)
    await q(payload, 'UPDATE retention_settings SET signin_log_months = 12')
  })

  it('GraphQL is held to it too', async () => {
    await newCase(payload, { closed: await ago(payload, '8 months') })
    const ask = (more = '') => admin.graphql(`mutation { updateRetentionSetting(data: { tier1Months: 7, tier2Months: 72, leadsMonths: 12, unconfirmedAccountDays: 30, signinLogMonths: 12, dormantAccountMonths: 24, dormantWarningDays: 30, emptyCompanyMonths: 12 ${more} }) { tier1Months } }`)
    const refused = await ask()
    expect(refused.data?.updateRetentionSetting ?? null).toBeNull()
    expect(JSON.stringify(refused.errors)).toContain('confirmRows')
    expect((await now()).tier1Months).toBe(12)
    // Asking back one other field only: the stored row decides, not the answer.
    const other = await admin.graphql(`mutation { updateRetentionSetting(data: { tier1Months: 7, tier2Months: 72, leadsMonths: 12, unconfirmedAccountDays: 30, signinLogMonths: 12, dormantAccountMonths: 24, dormantWarningDays: 30, emptyCompanyMonths: 12 }) { leadsMonths } }`)
    expect(other.data?.updateRetentionSetting ?? null).toBeNull()
    expect(await row()).toEqual({ tier1: 12, leads: 12 })
    expect((await ask(', confirmRows: 1')).data?.updateRetentionSetting).toEqual({ tier1Months: 7 })
  })

  it('an older version with a shorter period cannot be restored, with or without a number; one with longer periods can', async () => {
    await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 6 } })
    await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 30 } })
    const { docs } = (await admin.send('GET', `${PATH}/versions?limit=2&sort=-createdAt`)).body as { docs: { id: string; version: { tier1Months: number } }[] }
    const [long, short] = docs
    expect([long.version.tier1Months, short.version.tier1Months]).toEqual([30, 6])
    for (const body of [undefined, { confirmRows: 0 }]) {
      for (const more of ['', '?select[leadsMonths]=true', '?select[tier1Months]=false', '?draft=true']) {
        const res = await admin.send('POST', `${PATH}/versions/${short.id}${more}`, body)
        expect([more, res.status]).toEqual([more, 400])
        expect(res.body.errors[0].message).toContain('shorter period')
        expect((await row()).tier1).toBe(30)
      }
    }
    expect((await now()).tier1Months).toBe(30)
    await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 12 } })
    expect((await admin.send('POST', `${PATH}/versions/${long.id}`)).status).toBe(200)
    expect((await now()).tier1Months).toBe(30)
  })

  it('nor over the default: a version with 6 months is refused when 12 is stored', async () => {
    await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 6 } })
    const [short] = await versions(1)
    expect(short.version.tier1Months).toBe(6)
    await reset()
    expect((await row()).tier1).toBe(12)
    expect((await admin.send('POST', `${PATH}/versions/${short.id}`)).status).toBe(400)
    expect((await row()).tier1).toBe(12)
  })

  it('two Admins at the same moment: the second is compared with what the first saved', async () => {
    await payload.updateGlobal({ slug: 'retention-settings', data: { leadsMonths: 6 } })
    // One makes it longer, one saves the old 6 again. Whichever comes last, 12 to 6 never passes without its number.
    for (let i = 0; i < 5; i++) {
      const [longer, same] = await Promise.all([save({ leadsMonths: 12 }), save({ leadsMonths: 6 })])
      expect(longer.status).toBe(200)
      expect((await now()).leadsMonths).toBe(12) // had 6 come last it would have been refused
      expect([200, 400]).toContain(same.status)
      await payload.updateGlobal({ slug: 'retention-settings', data: { leadsMonths: 6 } })
    }
  })

  it('without saved settings a period under the default counts as shorter', async () => {
    const [row] = await q(payload, 'SELECT id FROM retention_settings')
    await q(payload, 'DELETE FROM retention_settings WHERE id = $1', [row.id])
    expect((await save({ leadsMonths: 11 })).status).toBe(400)
  })
})

it('site settings: asking for only some fields back does not get around the status rules, and does not refuse a good save (REST, GraphQL)', async () => {
  const PATH = '/globals/site-settings'
  const statuses = () => q(payload, 'SELECT key, label, is_closing AS "isClosing" FROM site_settings_application_statuses ORDER BY _order')
  const before = await statuses()
  const turned = before.map((s) => (s.key === 'started' ? { ...s, isClosing: !s.isClosing } : s))
  const removed = before.filter((s) => s.key !== 'started')
  for (const more of ['', '?select[applicationStatuses][key]=true&select[applicationStatuses][label]=true', '?select[companyName]=true', '?select[applicationStatuses]=false']) {
    for (const applicationStatuses of [turned, removed]) expect([more, (await admin.send('POST', `${PATH}${more}`, { applicationStatuses })).status]).toEqual([more, 400])
    const [{ company_name: companyName }] = await q(payload, 'SELECT company_name FROM site_settings')
    expect([more, (await admin.send('POST', `${PATH}${more}`, { companyName })).status]).toEqual([more, 200])
    expect(await statuses()).toEqual(before)
  }
  const list = turned.map((s) => `{ key: "${s.key}", label: "${s.label}", isClosing: ${s.isClosing} }`).join(', ')
  const { data, errors } = await admin.graphql(`mutation { updateSiteSetting(data: { applicationStatuses: [${list}] }) { companyName } }`)
  expect(data?.updateSiteSetting ?? null).toBeNull()
  expect(JSON.stringify(errors)).toContain('started')
  expect(await statuses()).toEqual(before)
})

it('site settings: an older version is restored when it breaks no rule, and refused with nothing changed when it does', async () => {
  const PATH = '/globals/site-settings'
  const statuses = () => q(payload, 'SELECT key, label, is_closing AS "isClosing", default_outcome AS "defaultOutcome" FROM site_settings_application_statuses ORDER BY _order')
  const newest = async () => (await admin.send('GET', `${PATH}/versions?limit=1&sort=-createdAt`)).body.docs[0].id as string
  const original = await statuses()
  const save = async (applicationStatuses: object[]) => {
    expect((await admin.send('POST', PATH, { applicationStatuses })).status).toBe(200)
    return newest()
  }
  const restore = async (id: string) => (await admin.send('POST', `${PATH}/versions/${id}`)).status
  try {
    const good = await save(original)
    const renamed = original.map((s) => (s.key === 'offer' ? { ...s, label: 'Another label' } : s)).reverse()
    await save(renamed)
    expect(await restore(good)).toBe(200)
    expect(await statuses()).toEqual(original) // labels, order and all

    // One that has a built-in status the other way round, and one that lacks a key made since.
    const turned = await newest()
    await q(payload, `UPDATE _site_settings_v_version_application_statuses SET is_closing = NOT is_closing WHERE _parent_id = $1 AND key = 'started'`, [turned])
    expect(await restore(turned)).toBe(400)
    expect(await statuses()).toEqual(original)
    const extra = [...original, { key: 'made_later', label: 'Made later', isClosing: false }]
    await save(extra)
    const now = await statuses()
    expect(await restore(good)).toBe(400)
    expect(await statuses()).toEqual(now)
  } finally {
    await q(payload, `DELETE FROM site_settings_application_statuses WHERE key = 'made_later'`)
    await payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses: original as never } })
  }
})

it('site settings: two Admins at the same moment cannot drop the key the other one just made', async () => {
  const original = await q(payload, 'SELECT key, label, is_closing AS "isClosing", default_outcome AS "defaultOutcome" FROM site_settings_application_statuses ORDER BY _order')
  const save = (applicationStatuses: object[]) => admin.send('POST', '/globals/site-settings', { applicationStatuses })
  try {
    for (let i = 0; i < 6; i++) {
      const key = `made_now_${i}`
      const have = (await q(payload, 'SELECT key, label, is_closing AS "isClosing", default_outcome AS "defaultOutcome" FROM site_settings_application_statuses ORDER BY _order'))
      const [added] = await Promise.all([save([...have, { key, label: key, isClosing: false }]), save(have)])
      expect(added.status).toBe(200)
      expect((await q(payload, 'SELECT 1 FROM site_settings_application_statuses WHERE key = $1', [key])).length).toBe(1)
    }
  } finally {
    await q(payload, `DELETE FROM site_settings_application_statuses WHERE key LIKE 'made_now_%'`)
    await payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses: original as never } })
  }
})
