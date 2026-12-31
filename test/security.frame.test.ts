import { globSync, readFileSync } from 'node:fs'
import { handleEndpoints, type Payload } from 'payload'
import config from '@payload-config'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { newAccount, PASSWORD, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { operations } from './openapi'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// G14 frame, step 6 of M12 Part B: the collections and globals are held by test/security.g14.test.ts (it compares its table with
// the built config both ways). This file holds the two kinds of surface that file does not list by itself: every endpoint of ours,
// and every table that is not a Payload collection.

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
const q = async (text: string) => (await payload.db.pool.query(text)).rows as { name: string }[]

// ---- Endpoints ----
// Each operation of openapi.json (which test/security.openapi.test.ts ties to the code both ways) says who may call it and which
// test file tries every other role. 'here' = this file does it; for the other rows `who` is a note, and the file named is the proof. A new endpoint fails until it has a row.
type Who = 'public' | 'cron' | 'accounts' | 'students' | 'students and case staff' | 'case staff' | 'admin' | 'company admin' | 'sales and admin' | 'company admin, sales and admin' | 'admin, adviser, editor and sales'
const row = (who: Who, tried: string) => ({ who, tried })
const ACCOUNT_ONLY = (tried = 'here') => row('accounts', tried)
const OPS: Record<string, { who: Who; tried: string }> = {
  signUp: row('public', 'security.accounts.test.ts'), confirmEmail: row('public', 'security.accounts.test.ts'), resendConfirmation: row('public', 'security.sweep.test.tsx'),
  forgotPassword: row('public', 'security.accounts.test.ts'), resetPassword: row('public', 'security.accounts.test.ts'), signIn: row('public', 'security.sweep.test.tsx'),
  signOut: ACCOUNT_ONLY(), whoAmI: row('public', 'security.accounts.test.ts'), refreshLogin: ACCOUNT_ONLY(), updateAccount: ACCOUNT_ONLY(), changePassword: ACCOUNT_ONLY(),
  changeEmail: ACCOUNT_ONLY(), confirmEmailChange: row('public', 'security.sweep.test.tsx'), exportMyData: ACCOUNT_ONLY(), deleteAccount: ACCOUNT_ONLY(),
  listSaved: ACCOUNT_ONLY(), saveItem: row('students', 'here'), unsaveItem: row('students', 'here'),
  listApplications: row('students and case staff', 'security.applications.test.ts'), listStatuses: row('students', 'security.applications.test.ts'),
  startApplication: row('students', 'security.applications.test.ts'), readApplication: row('students and case staff', 'security.applications.test.ts'),
  saveAnswers: row('students', 'security.applications.test.ts'), sendApplication: row('students', 'security.applications.test.ts'), deleteApplication: row('students', 'security.applications.test.ts'),
  staffForgotPassword: row('public', 'security.staffForgot.test.ts'),
  resetStaffTwoStep: row('admin', 'security.sweep.test.tsx'), startJob: row('cron', 'security.sweep.test.tsx'), // refused to every person
  confirmStoppedRun: row('admin', 'security.stoppedRuns.test.ts'),
  listFreeSlots: row('students', 'security.portal.test.ts'), listMyBookings: row('students', 'security.portal.test.ts'), bookSlot: row('students', 'security.portal.test.ts'),
  cancelBooking: row('students', 'security.portal.test.ts'), openSlots: row('case staff', 'security.portal.test.ts'), withdrawSlot: row('case staff', 'security.portal.test.ts'),
  bookForStudent: row('case staff', 'security.portal.test.ts'), cancelForStudent: row('case staff', 'security.portal.test.ts'), reassignSlot: row('admin', 'security.portal.test.ts'),
  listMyMessages: row('students', 'security.portal.test.ts'), sendMessage: row('students', 'security.portal.test.ts'), markRead: row('students and case staff', 'security.portal.test.ts'),
  replyToStudent: row('case staff', 'security.portal.test.ts'),
  requestQuote: row('public', 'security.leads.test.ts'), subscribeNotify: row('public', 'security.leads.test.ts'), confirmSignup: row('public', 'security.sweep.test.tsx'),
  unsubscribeSignup: row('public', 'security.sweep.test.tsx'), leadCounts: row('admin, adviser, editor and sales', 'security.leads.test.ts'), leadsPrivacy: row('admin', 'security.leads.test.ts'),
  personPrivacy: row('admin', 'security.sweep.test.tsx'),
  goToPartner: row('public', 'security.public.test.tsx'), searchSite: row('public', 'security.public.test.tsx'),
  documentUploadLink: row('students and case staff', 'security.documents.test.ts'), createDocument: row('students and case staff', 'security.documents.test.ts'),
  deleteDocument: row('students and case staff', 'security.documents.test.ts'), openDocument: row('students and case staff', 'security.documents.test.ts'),
  waitingDocuments: row('students', 'security.fileWays.test.ts'), correctBirthDate: row('admin', 'security.birthDate.test.tsx'),
  inviteCompanyFromQuote: row('sales and admin', 'security.companies.test.ts'), linkQuoteToCompany: row('sales and admin', 'security.sweep.test.tsx'),
  inviteCompanyMember: row('company admin, sales and admin', 'security.companies.test.ts'),
  resendCompanyInvite: row('company admin, sales and admin', 'security.companies.test.ts'), removeCompanyMember: row('company admin, sales and admin', 'security.companies.test.ts'),
  setCompanyRole: row('company admin, sales and admin', 'security.salesDesk.test.tsx'), acceptCompanyInvite: row('public', 'security.companies.test.ts'),
}

describe('every endpoint has a row', () => {
  it('the operations of openapi.json and the rows here are the same list', () => {
    expect(operations.map((o) => o.operation.operationId).sort(), 'a new endpoint: add a row to OPS (who may call it, and the test that tries every other role)').toEqual(Object.keys(OPS).sort())
  })

  it('no address is served outside Payload, where the rows above would not see it', () => {
    expect(globSync('src/{app,pages}/**/{route.*,api/**/*}').filter((f) => /\.[jt]sx?$/.test(f)).sort(), 'a new route handler: say here why it is not a Payload endpoint, and test every role on it').toEqual([
      'src/app/(frontend)/sitemap.xml/route.ts', // public by design
      'src/app/(payload)/api/[...slug]/route.ts', // Payload's own: all of the rows above
    ])
  })

  it('the test named for each operation really mentions its address', () => {
    const wrong = operations.filter(({ operation, path }) => {
      const { tried } = OPS[operation.operationId]
      return tried !== 'here' && !readFileSync(`test/${tried}`, 'utf8').includes(path.split('{')[0].replace(/\/$/, ''))
    })
    expect(wrong.map((o) => `${o.method} ${o.path}`)).toEqual([])
  })

  it('a row says public exactly when openapi.json lets a visitor in', () => {
    const open = operations.filter(({ operation }) => {
      const { security } = operation as unknown as { security: object[] }
      return !security.length || security.some((s) => !Object.keys(s).length)
    })
    expect(open.map((o) => o.operation.operationId).sort()).toEqual(Object.entries(OPS).filter(([, r]) => r.who === 'public').map(([id]) => id).sort())
  })
})

describe('the endpoints no other file tries as every role', () => {
  const callers: Record<string, Browser> = {}
  const accounts: Who[] = ['accounts']
  beforeAll(async () => {
    vi.stubEnv('VERCEL', '1')
    callers.anonymous = new Browser()
    for (const kind of ['student', 'company']) {
      const { email } = await newAccount(payload, { kind })
      callers[kind] = new Browser()
      await callers[kind].send('POST', '/accounts/login', { email, password: PASSWORD })
    }
    for (const role of ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const) callers[role] = await staffBrowser(payload, role)
    callers['admin without 2-step'] = new Browser()
    await callers['admin without 2-step'].login((await newStaff(payload, 'admin')).email)
    // `me` answers 200 with no user to anyone: each caller must be who the name says, or a failed login would pass as a visitor.
    const me = async (name: string, path: string) => ((await callers[name].send('GET', path)).body?.user as { id: string } | null)?.id
    for (const name of ['student', 'company']) expect(await me(name, '/accounts/me'), name).toBeTruthy()
    for (const name of ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer']) expect(await me(name, '/users/me'), name).toBe((callers[name] as Browser & { id: string }).id)
    expect(await callers['admin without 2-step'].strategy()).toBe('local-jwt')
    expect(await callers.admin.strategy()).toBe('totp')
  }, 60_000)
  afterAll(() => vi.unstubAllEnvs())

  const may = (who: Who, caller: string) => who === 'accounts' ? ['student', 'company'].includes(caller) : who === 'students' && caller === 'student'

  it.each(operations.filter(({ operation }) => OPS[operation.operationId].tried === 'here'))('$method $path refuses everyone who is not allowed', async ({ method, path, operation }) => {
    const { who } = OPS[operation.operationId]
    expect(accounts.concat(['students'])).toContain(who)
    const schema = operation.requestBody?.content['application/json'].schema
    const body = schema ? Object.fromEntries((schema.required ?? []).map((n) => [n, schema.properties?.[n]?.examples?.[0]])) : undefined
    const url = path.replace('{id}', crypto.randomUUID())
    const wrong: string[] = []
    for (const [name, browser] of Object.entries(callers)) {
      if (may(who, name)) continue
      const request = new Request(`http://localhost/api${url}`, {
        method: method.toUpperCase(),
        headers: browser.headers({ 'content-type': 'application/json', 'x-vercel-forwarded-for': browser.address }),
        body: body === undefined ? undefined : JSON.stringify(body),
      })
      const { status } = await browser.visit(() => handleEndpoints({ config, request }))
      if (![401, 403, ...(operation.operationId === 'signOut' && name === 'anonymous' ? [400] : [])].includes(status)) wrong.push(`${name} got ${status}`)
    }
    expect(wrong).toEqual([])
  })
})

// ---- Tables ----
// Every table in `public` is one Payload built for a collection or global (its own, its versions, its lists), or is named here
// with what writes it. Nothing else may exist: such a table has no access rule from Payload, only the lock-down of its migration.
const CUSTOM: Record<string, string> = {
  click_daily: 'src/site/go.ts (partner link counts)',
  document_access_log: 'src/documents/log.ts',
  form_rate: 'src/db/formRate.ts',
  privacy_log: 'src/leads/data.ts (logPrivacy)',
  signin_log: 'src/signInLog.ts',
  site_version: 'src/db/siteVersion.ts (trigger)',
  stopped_runs: 'src/jobs/stopped.ts',
  totp_reset_log: 'src/staff/resetTotp.ts',
}
describe('every table', () => {
  // A table named like a collection's prefix counts as that collection's only if it hangs off it (`_parent_id` or `parent_id`).
  const names = () => [...Object.keys(payload.collections), ...payload.config.globals.map((g) => g.slug)].map((s) => s.replaceAll('-', '_'))
  const built = (t: string, children: Set<string>) =>
    names().some((n) => t === n || t === `_${n}_v` || ((t.startsWith(`${n}_`) || t.startsWith(`_${n}_v_`)) && children.has(t)))

  it('is a Payload collection or global, or is named in CUSTOM', async () => {
    const children = new Set((await q(`SELECT DISTINCT table_name AS name FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('_parent_id', 'parent_id')`)).map((t) => t.name))
    const found = (await q(`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`)).map((t) => t.name).filter((t) => !built(t, children))
    expect(found.sort(), 'a new table outside Payload: add it to CUSTOM with what writes it, and to deletePerson and exportPerson if it holds a person').toEqual(Object.keys(CUSTOM).sort())
  })

  it('has no REST route, for anyone, under its own name', async () => {
    const admin = await staffBrowser(payload, 'admin')
    for (const table of Object.keys(CUSTOM)) {
      expect(Object.keys(payload.collections), table).not.toContain(table.replaceAll('_', '-'))
      for (const caller of [new Browser(), admin]) {
        const res = await caller.visit(() => handleEndpoints({ config, request: new Request(`http://localhost/api/${table.replaceAll('_', '-')}`, { headers: caller.headers() }) }))
        expect(res.status, `${table} ${caller === admin ? 'as Admin' : 'as a visitor'}`).toBe(404)
      }
    }
  })

  it('each file named for a table exists, so the list is not stale', () => {
    for (const [table, writer] of Object.entries(CUSTOM)) expect(() => readFileSync(writer.split(' ')[0], 'utf8'), table).not.toThrow()
  })
})
