import config from '@payload-config'
import { handleEndpoints, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import spec from '../openapi.json'
import QuotePage from '../src/app/(frontend)/(site)/corporate/quote/page'
import ConfirmPage from '../src/app/(frontend)/(site)/notify/confirm/page'
import NotifyPage from '../src/app/(frontend)/(site)/notify/[pillar]/page'
import UnsubscribePage from '../src/app/(frontend)/(site)/notify/unsubscribe/page'
import { GET as sitemap } from '../src/app/(frontend)/sitemap.xml/route'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, fakeMail, settle, waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { op } from './facts.helpers'
import { Browser } from './http'
import { form, ip, q, quoteBody, quotesOf, signupBody, signupsOf } from './leads.helpers'
import { document, LegalPage, PillarPage, routes, seed, seedMore, withSettings, word, type Seed } from './public.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// M5 security sweep (doc 08 M5, gate A6): every public page and every Part A endpoint, tried as an anonymous visitor, a
// student and each of the seven staff roles (2-step passed), plus an Admin who has not passed 2-step. The rule that
// decides each answer is written in the table next to it, so a change of rule shows up here and not only in G14.
// Part A surfaces only: the student portal, documents and company accounts have their own tests.

const ROLES = ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
type Who = 'anonymous' | 'student' | (typeof ROLES)[number] | 'admin without 2-step'
const WHO: Who[] = ['anonymous', 'student', ...ROLES, 'admin without 2-step']
// Admin and Editor see drafts, archived rows and the internal fields (user model 2.1); everybody else reads like the public.
const SEES_ALL = new Set<Who>(['admin', 'editor'])
const PUBLIC_COLLECTIONS = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost-figures', 'essentials', 'guide-pages', 'visa-steps', 'pages', 'media']
// The fields only Admin and Editor may ever read, and the words a visitor must never meet.
const STAFF_ONLY_KEYS = ['agreementNote', 'logoPermissionOn', 'uploadedBy', 'changedBy']
const SECRET_NOTE = 'SECRET-NOTE'
const LOGO_DATE = '2026-03-17'

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let s: Seed
let more: Awaited<ReturnType<typeof seedMore>>
let restore: () => Promise<void>
const caller = {} as Record<Who, Browser>
const hiddenIds: Record<string, string> = {}

const startedAt = new Date()
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  mail = fakeMail(payload)
  // The hourly form limit remembers earlier runs by a keyed hash, so a test address cannot be picked out: every row in this
  // test database is a test row, and a request from an address another test file used this hour must not be a 429.
  await payload.db.pool.query('DELETE FROM form_rate')
  vi.stubEnv('VERCEL', '1') // so each request has its own address for the form limit (src/db/formRate.ts)
  restore = await withSettings(payload)
  s = await seed(payload)
  more = await seedMore(payload)
  await payload.db.pool.query('UPDATE partners SET logo_permission_on = $1 WHERE id = $2', [LOGO_DATE, s.ids.partner])
  await payload.db.pool.query('UPDATE _partners_v SET version_logo_permission_on = $1 WHERE parent_id = $2', [LOGO_DATE, s.ids.partner])
  const titles = { draftCourse: ['courses', 'title'], archivedCourse: ['courses', 'title'], draftPartner: ['partners', 'name'], draftScholarship: ['scholarships', 'title'], draftGuide: ['guide_pages', 'title'] } as const
  for (const [name, [table, column]] of Object.entries(titles)) {
    const { rows } = await payload.db.pool.query(`SELECT id FROM ${table} WHERE ${column} LIKE $1`, [`%${s.hidden[name as keyof typeof s.hidden]}`])
    hiddenIds[name] = rows[0].id
  }
  for (const role of ROLES) {
    caller[role] = new Browser()
    await caller[role].enrol((await newStaff(payload, role)).email)
    expect(await caller[role].strategy(), role).toBe('totp')
  }
  caller['admin without 2-step'] = new Browser()
  await caller['admin without 2-step'].login((await newStaff(payload, 'admin')).email)
  expect(await caller['admin without 2-step'].strategy()).toBe('local-jwt')
  caller.student = new Browser()
  await caller.student.send('POST', '/accounts/login', { email: (await signedIn(payload)).email, password: PASSWORD })
  caller.anonymous = new Browser()
})
afterAll(async () => {
  // The cost calculator reads every cost figure: take away the ones seedMore added in this file's run too.
  await payload.db.pool.query('DELETE FROM _cost_figures_v WHERE parent_id IN (SELECT id FROM cost_figures WHERE created_at >= $1)', [startedAt])
  await payload.db.pool.query('DELETE FROM cost_figures WHERE created_at >= $1', [startedAt])
  // The menu footer lists every legal page and perf.account.test.tsx budgets that list, so take the one this file added away.
  await payload.db.pool.query('DELETE FROM _pages_v WHERE parent_id IN (SELECT id FROM pages WHERE slug = $1)', [more.legal])
  await payload.db.pool.query('DELETE FROM pages WHERE slug = $1', [more.legal])
  vi.unstubAllEnvs()
  await restore()
  await payload.destroy()
})

const hiddenWords = () => Object.values(s.hidden)
// A field name inside an error message is only text; a leak is the field as a key of a document.
const parse = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}
const hasKey = (value: unknown, key: string): boolean =>
  !!value && typeof value === 'object' && (key in value || Object.values(value).some((v) => hasKey(v, key)))
// An Admin who has not passed 2-step is refused public content over REST too (G13: the staff branch of a public rule
// keeps the 2-step check). The pages are not affected: they read as a visitor.
const readStatus = (who: Who, ifAllowed: number) => (who === 'admin without 2-step' ? 403 : ifAllowed)
const leaks = (text: string, who: Who): string[] => {
  const found: string[] = []
  if (!SEES_ALL.has(who)) {
    for (const w of [...hiddenWords(), SECRET_NOTE, LOGO_DATE]) if (text.includes(w)) found.push(w)
    for (const key of STAFF_ONLY_KEYS) if (hasKey(parse(text), key)) found.push(key)
  }
  if (/password|"hash"|"salt"|totpSecret|totp_secret|unsubscribeTokenHash|_verificationToken|resetPasswordToken/i.test(text)) found.push('a secret field')
  return found
}

describe('public content over the REST API, one answer per caller', () => {
  it.each(PUBLIC_COLLECTIONS)('%s: everybody reads, and only Admin and Editor see drafts, archived rows and internal fields', async (slug) => {
    for (const who of WHO) {
      const res = await caller[who].send('GET', `/${slug}?limit=100&depth=2&draft=true`)
      expect([who, res.status]).toEqual([who, readStatus(who, 200)])
      const text = JSON.stringify(res.body)
      expect(leaks(text, who), `${slug} as ${who}`).toEqual([])
      if (res.status !== 200) continue
      const statuses = new Set((res.body.docs as { _status?: string }[]).map((d) => d._status))
      if (!SEES_ALL.has(who)) expect([...statuses].filter((x) => x === 'draft'), `${slug} as ${who}`).toEqual([])
    }
  })

  it('the positive control: Admin and Editor do see the hidden rows and the internal notes, so the checks above can fail', async () => {
    for (const who of ['admin', 'editor'] as const) {
      const partners = JSON.stringify((await caller[who].send('GET', '/partners?limit=100&depth=0&draft=true')).body)
      expect(partners, who).toContain(SECRET_NOTE)
      expect(partners, who).toContain(s.hidden.draftPartner)
      expect(partners, who).toContain(LOGO_DATE)
      const courses = JSON.stringify((await caller[who].send('GET', '/courses?limit=100&depth=0&draft=true')).body)
      expect(courses, who).toContain(s.hidden.draftCourse)
      expect(courses, who).toContain(s.hidden.archivedCourse)
    }
  })

  it('one hidden row asked for by its id is a 404 for everybody but Admin and Editor', async () => {
    for (const [name, collection] of [['draftCourse', 'courses'], ['archivedCourse', 'courses'], ['draftPartner', 'partners'], ['draftScholarship', 'scholarships'], ['draftGuide', 'guide-pages']] as const) {
      for (const who of WHO) {
        const res = await caller[who].send('GET', `/${collection}/${hiddenIds[name]}?depth=2`)
        expect([name, who, res.status]).toEqual([name, who, readStatus(who, SEES_ALL.has(who) ? 200 : 404)])
      }
    }
  })

  // Filtering or sorting on a field you may not read would let you read it one letter at a time.
  const PROBES = [
    'partners?where[agreementNote][like]=SECRET',
    'partners?where[logoPermissionOn][exists]=true',
    'partners?sort=agreementNote',
    'partners?select[agreementNote]=true',
    'courses?where[partner.agreementNote][like]=SECRET&depth=2',
    'courses?sort=partner.agreementNote',
    'media?where[uploadedBy][exists]=true',
    'media?sort=uploadedBy',
    'partners?where[_status][equals]=draft',
    'courses?where[archivedAt][exists]=true',
  ]
  it.each(PROBES)('%s tells nobody but Admin and Editor anything hidden', async (probe) => {
    for (const who of WHO) {
      const res = await caller[who].send('GET', `/${probe}`)
      const text = JSON.stringify(res.body)
      expect(leaks(text, who), `${probe} as ${who}`).toEqual([])
      // Asking about a field you may not read is refused outright (400), whether to filter, to sort or to follow it to the
      // partner. `select` of such a field is allowed to answer, with the field left out (the leak check above).
      if (!SEES_ALL.has(who) && /agreementNote|logoPermissionOn|uploadedBy/.test(probe) && !probe.includes('select[')) expect(res.status, `${probe} as ${who}`).toBe(readStatus(who, 400))
      // The same question from Admin and Editor is a plain 200, so the 400 above is a refusal and not a broken probe.
      if (SEES_ALL.has(who)) expect(res.status, `${probe} as ${who}`).toBe(200)
      if (!SEES_ALL.has(who) && /_status\]\[equals\]=draft|archivedAt/.test(probe)) expect(res.body.totalDocs ?? 0, `${probe} as ${who}`).toBe(0)
    }
  })

  it('version lists are for Admin and Editor only', async () => {
    for (const slug of ['partners', 'courses', 'pages', 'guide-pages']) {
      for (const who of WHO) {
        const res = await caller[who].send('GET', `/${slug}/versions?limit=5`)
        expect([slug, who, res.status]).toEqual([slug, who, SEES_ALL.has(who) ? 200 : 403])
      }
    }
  })

  it('writing is for Admin and Editor only (an empty create is a 400 for them, a 403 for the rest), and only Admin deletes', async () => {
    for (const who of WHO) {
      const create = await caller[who].send('POST', '/scholarships', {})
      expect([who, create.status]).toEqual([who, SEES_ALL.has(who) ? 400 : 403])
      const change = await caller[who].send('PATCH', `/partners/${s.ids.partner}`, { website: 'not a url' })
      expect([who, change.status]).toEqual([who, SEES_ALL.has(who) ? 400 : 403])
      const del = await caller[who].send('DELETE', `/partners/${s.ids.partner}`)
      expect(who === 'admin' ? [400, 403, 409] : [403], `delete as ${who}`).toContain(del.status) // Admin is refused too: the partner has courses
    }
    expect((await payload.findByID({ collection: 'partners', id: s.ids.partner, depth: 0 })).name).toContain(s.live.partner)
  })

  it('the site settings: everybody reads the company details; the application statuses only verified staff', async () => {
    const MARK = 'sent_to_iec' // one of the status keys every database starts with
    for (const who of WHO) {
      const res = await caller[who].send('GET', '/globals/site-settings?depth=1')
      expect([who, res.status]).toEqual([who, 200])
      expect(res.body.companyName).toBe('Test Company')
      const sees = (ROLES as readonly string[]).includes(who)
      expect(JSON.stringify(res.body).includes(MARK), who).toBe(sees)
      if (who !== 'admin') expect((await caller[who].send('POST', '/globals/site-settings', { companyName: 'Hacked' })).status, `write as ${who}`).toBe(403)
    }
    expect((await payload.findGlobal({ slug: 'site-settings' })).companyName).toBe('Test Company')
  })
})

describe('what is not public is closed to the public, whatever the collection', () => {
  // Who may list each closed Part A collection (G14 table, doc 07 4.2, 4.10). `own` means one row, their own.
  const LIST: Record<string, Who[]> = {
    'quote-requests': ['admin', 'sales'],
    signups: ['admin'],
    'short-links': ['admin', 'editor'],
    users: [...ROLES], // each sees only their own row; Admin sees all
    companies: ['admin', 'sales'], // M10, G14 table: Sales and Admin read both; company people get their company through their own pages
    'company-members': ['admin', 'sales'],
  }
  it('every collection that is not public refuses an anonymous visitor and a student with 403, and the Part A ones answer each role as the table says', async () => {
    // Payload's own collections (payload-*, totp-attempts) are in the G14 table with their by-design exceptions.
    const closed = Object.keys(payload.collections).filter((c) => !PUBLIC_COLLECTIONS.includes(c) && !/^payload-|^totp-/.test(c))
    expect(closed.sort()).toEqual(expect.arrayContaining(['quote-requests', 'signups', 'short-links', 'users', 'accounts']))
    for (const slug of closed) {
      for (const who of ['anonymous', 'student', 'admin without 2-step'] as const) {
        const res = await caller[who].send('GET', `/${slug}?limit=2`)
        // A student reads their own rows of the Part B collections: test/security.accounts.test.ts and the portal tests.
        if (who === 'student' && !Object.keys(LIST).includes(slug)) continue
        if (slug === 'users' && who === 'admin without 2-step') {
          expect(res.body.totalDocs ?? 0, 'password only reads at most its own row').toBeLessThanOrEqual(1)
          continue
        }
        expect([slug, who, res.status]).toEqual([slug, who, 403])
      }
    }
    for (const [slug, who] of Object.entries(LIST)) {
      for (const role of ROLES) {
        const res = await caller[role].send('GET', `/${slug}?limit=50`)
        const allowed = who.includes(role)
        expect([slug, role, res.status]).toEqual([slug, role, allowed ? 200 : 403])
        if (slug === 'users' && role !== 'admin') expect(res.body.docs.length, 'only their own row').toBe(1)
      }
    }
  })

  it('student documents (M8): Admin and Adviser list them, nobody else, and a visitor gets 403', async () => {
    for (const who of WHO) {
      if (who === 'student') continue // their own rows: test/security.documents.test.ts
      const res = await caller[who].send('GET', '/student-documents?limit=2')
      expect([who, res.status]).toEqual([who, who === 'anonymous' ? 403 : ['admin', 'adviser'].includes(who) ? 200 : 403])
    }
  })

  it('retention settings: Admin only', async () => {
    for (const who of WHO) {
      const res = await caller[who].send('GET', '/globals/retention-settings')
      expect([who, res.status]).toEqual([who, who === 'admin' ? 200 : 403])
    }
  })

  it('a staff list never carries a password, a token hash or a 2-step secret, for Admin either', async () => {
    const quote = await api('POST', '/quote-requests/submit', quoteBody(), { ip: ip() })
    expect(quote.status).toBe(200)
    // An invite waiting (M10): its token hash is a credential until it is used.
    const invited = await caller.admin.send('POST', '/company-members/invite-from-quote', { quote: (await payload.find({ collection: 'quote-requests', limit: 1, sort: '-createdAt', overrideAccess: true })).docs[0].id })
    expect(invited.status).toBe(200)
    for (const slug of ['users', 'quote-requests', 'signups', 'short-links', 'companies', 'company-members']) {
      const res = await caller.admin.send('GET', `/${slug}?limit=50&depth=2`)
      expect(res.status, slug).toBe(200)
      if (slug === 'company-members') expect(res.body.totalDocs, 'a waiting invite to look at').toBeGreaterThan(0)
      expect(JSON.stringify(res.body), slug).not.toMatch(/"(password|hash|salt|totpSecret|totp_secret|unsubscribeTokenHash|resetPasswordToken|_verificationToken|inviteTokenHash|invite_token_hash)"/)
    }
  })
})

describe('every endpoint that needs a login refuses a visitor', () => {
  const protectedOps = Object.entries(spec.paths as unknown as Record<string, Record<string, { security?: object[] }>>).flatMap(([path, methods]) =>
    Object.entries(methods)
      .filter(([, o]) => Array.isArray(o.security) && o.security.length > 0 && !o.security.some((x) => Object.keys(x).length === 0))
      .map(([method]) => [method.toUpperCase(), path] as const),
  )
  it('there are protected endpoints, and the open ones are the ones this sweep knows', () => {
    expect(protectedOps.length).toBeGreaterThan(20)
    const open = Object.entries(spec.paths as unknown as Record<string, Record<string, { security?: object[] }>>).flatMap(([path, methods]) =>
      Object.entries(methods).filter(([, o]) => Array.isArray(o.security) && o.security.length === 0).map(([m]) => `${m.toUpperCase()} ${path}`),
    )
    expect(open.sort()).toEqual([
      'GET /go/{slug}',
      'GET /search',
      'POST /accounts/confirm',
      'POST /accounts/confirm-email-change',
      'POST /accounts/forgot-password',
      'POST /accounts/login',
      'POST /accounts/resend-confirmation',
      'POST /accounts/reset-password',
      'POST /accounts/sign-up',
      'POST /company-members/accept', // M10: the person invited has no account yet, so the secret in the emailed link is the credential; a wrong one is a 400 for everyone (below)
      'POST /quote-requests/submit',
      'POST /signups/confirm',
      'POST /signups/subscribe',
      'POST /signups/unsubscribe',
      'POST /users/forgot-password', // staff who cannot sign in; the hourly limit and the neutral answer are in security.staffForgot.test.ts
    ])
  })

  it('answers 400, 401, 403 or 404 to an anonymous visitor, never a success and never a 500', async () => {
    for (const [method, path] of protectedOps) {
      const url = path.replace(/\{\w+\}/g, crypto.randomUUID())
      const sends = method === 'GET' ? undefined : {}
      const res = await caller.anonymous.send(method, url, sends)
      expect([method, path, [400, 401, 403, 404].includes(res.status) ? 'refused' : res.status]).toEqual([method, path, 'refused'])
    }
  })

  it('a student is refused the staff endpoints, with 403', async () => {
    const staffOnly = protectedOps.filter(([, p]) => /^\/(leads|users|stopped-runs|consultation-slots\/(open|withdraw|book-for|cancel-for|reassign)|messages\/reply|applications\/\{id\}\/birth-date)/.test(p))
    expect(staffOnly.length, 'the filter must find the staff endpoints').toBeGreaterThan(5)
    expect(staffOnly.map(([, p]) => p)).toContain('/applications/{id}/birth-date')
    for (const [method, path] of staffOnly) {
      const res = await caller.student.send(method, path.replace(/\{\w+\}/g, crypto.randomUUID()), method === 'GET' ? undefined : {})
      expect([method, path, res.status]).toEqual([method, path, 403])
    }
  })
})

describe('the staff screens that read leads, by role', () => {
  it('counts: Admin, Adviser, Editor and Sales with 2-step; nobody else, and nobody without 2-step', async () => {
    for (const who of WHO) {
      const res = await caller[who].send('GET', '/leads/counts')
      const ok = ['admin', 'adviser', 'editor', 'sales'].includes(who)
      expect([who, res.status]).toEqual([who, ok ? 200 : 403])
      if (ok) expect(JSON.stringify(res.body)).not.toMatch(/@|"email"|"name"/)
    }
  })

  it('the privacy tool: Admin with 2-step only, and only with the tick', async () => {
    const email = `nobody-${crypto.randomUUID()}@test.invalid`
    for (const who of WHO) {
      const res = await caller[who].send('POST', '/leads/privacy', { action: 'find', email, requestCameFromThisAddress: true })
      expect([who, res.status]).toEqual([who, who === 'admin' ? 200 : 403])
    }
    expect((await caller.admin.send('POST', '/leads/privacy', { action: 'find', email })).status).toBe(400)
  })

  it('the privacy screen for a person: find, export and delete are for an Admin with 2-step only, and only with the tick', async () => {
    const email = `nobody-${crypto.randomUUID()}@test.invalid`
    const bodies = { find: [200, {}], export: [200, { format: 'json' }], delete: [409, { account: crypto.randomUUID(), emailConfirmed: true, createdAt: '2026-01-01T00:00:00.000Z', typedAgain: email }] } as const // 409: there is no such account
    for (const [action, [ok, more]] of Object.entries(bodies)) {
      for (const who of WHO) {
        const res = await caller[who].send('POST', '/leads/privacy/person', { action, email, requestCameFromThisAddress: true, reference: 'REQ-014', ...more })
        expect([action, who, res.status]).toEqual([action, who, who === 'admin' ? ok : 403])
      }
      expect((await caller.admin.send('POST', '/leads/privacy/person', { action, email, reference: 'REQ-014', ...more })).status, action).toBe(400)
    }
  })

  it('the scheduled jobs answer 401 to every signed-in person, Admin too: only the server secret starts them', async () => {
    vi.stubEnv('CRON_SECRET', 'a-test-secret-of-sixteen-or-more')
    try {
      for (const who of WHO) {
        const res = await caller[who].send('POST', '/jobs/clear-old-logs', {})
        expect([who, res.status]).toEqual([who, 401])
      }
    } finally {
      vi.unstubAllEnvs()
      vi.stubEnv('VERCEL', '1')
    }
  })

  it('allowing a stopped clean-up: Admin with 2-step only, and a run that is not waiting is a 409', async () => {
    for (const who of WHO) {
      const res = await caller[who].send('POST', '/stopped-runs/confirm', { run: 999999999, number: 1 })
      expect([who, res.status]).toEqual([who, who === 'admin' ? 409 : who === 'anonymous' ? 401 : 403])
    }
  })

  it('reset 2-step: Admin with 2-step only, never for oneself', async () => {
    const other = await newStaff(payload, 'adviser')
    for (const who of WHO) {
      const res = await caller[who].send('POST', `/users/${other.id}/reset-2fa`, {})
      if (who === 'admin') expect(res.status, who).toBe(200)
      else expect([who, res.status]).toEqual([who, 403])
    }
  })
})

// M10 (company accounts) and M8 (student documents), added to the sweep one endpoint at a time. Each row says who may use
// the endpoint and why; the answer for everyone else is the refusal below. A made-up id gives 404 where the person is allowed.
describe('the company and document endpoints, as every caller', () => {
  const id = crypto.randomUUID()
  const is = (...allowed: Who[]) => (who: Who) => allowed.includes(who)
  // [method, path, body, who may use it, status for them with a made-up id, status for a visitor, why]
  const ENDPOINTS: [string, string, unknown, (who: Who) => boolean, number, number, string][] = [
    ['POST', '/company-members/accept', { token: 'not-a-token' }, () => true, 400, 400, 'open on purpose: the emailed token is the credential, so a wrong one is refused the same for everyone'],
    ['POST', '/company-members/invite-from-quote', { quote: id }, is('admin', 'sales'), 404, 401, 'Sales or Admin with 2-step turn a quote into a company'],
    ['POST', '/company-members/resend', { member: id }, is('admin', 'sales'), 404, 401, 'Sales or Admin with 2-step renew an invite (a company admin does too, tested in security.companies.test.ts)'],
    ['POST', '/company-members/remove', { member: id }, is('admin', 'sales'), 404, 401, 'same rule as resend; only an Admin takes out somebody who joined (security.salesDesk.test.tsx)'],
    ['POST', '/company-members/invite', { company: id, email: 'a@test.invalid', role: 'member' }, is('admin', 'sales'), 404, 401, 'Sales or Admin with 2-step for any company (a company admin does too, tested in security.companies.test.ts)'],
    ['POST', '/company-members/link-quote', { quote: id, company: null }, is('admin', 'sales'), 404, 401, 'Sales or Admin with 2-step say which company a quote belongs to'],
    ['POST', '/company-members/set-role', { member: id, role: 'company_admin' }, is('admin', 'sales'), 404, 401, 'Sales or Admin with 2-step, only for a company without a company admin (security.salesDesk.test.tsx); a company admin in their own company'],
    ['POST', '/storage-s3-generate-signed-url', { collectionSlug: 'student-documents', filename: 'a.pdf', mimeType: 'application/pdf', filesize: 100 }, is('admin', 'adviser', 'student'), 200, 401, 'a student, or an Adviser or Admin with 2-step, may ask for an upload link'],
    ['POST', `/student-documents/${id}/delete`, {}, is('admin', 'adviser', 'student'), 404, 401, 'a student their own file, an Adviser or Admin any; no other role'],
  ]
  it.each(ENDPOINTS)('%s %s: %#', async (method, path, body, may, status, visitor) => {
    for (const who of WHO) {
      const res = await caller[who].send(method, path, body)
      const want = who === 'anonymous' ? visitor : may(who) ? status : 403
      expect([who, res.status]).toEqual([who, want])
    }
  })

  it('opening a file by name: nobody gets one that does not exist, and a visitor is told no', async () => {
    for (const who of WHO) {
      const res = await caller[who].send('GET', `/student-documents/file/${id}.pdf`)
      expect([who, res.status]).toEqual([who, 403])
    }
  })

  it('recording an upload with a body that is not the upload form is refused: 403 for a visitor, 400 for a signed-in person', async () => {
    for (const who of WHO) {
      const res = await caller[who].send('POST', '/student-documents', {})
      expect([who, res.status]).toEqual([who, who === 'anonymous' ? 403 : 400])
    }
  })
})

describe('the counted link and the forms, as every caller', () => {
  // `Browser.send` checks every answer against a JSON schema, which a redirect has none of: ask the handler directly.
  const raw = async (who: Who, method: string, path: string, body?: unknown) => {
    const b = caller[who]
    const headers = b.headers({ 'content-type': 'application/json', 'x-vercel-forwarded-for': ip() })
    return b.visit(() => handleEndpoints({ config, request: new Request(`http://localhost:3000/api${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }) }))
  }

  it('/go/<slug> forwards everybody to the stored address, with no cookie, and sends a bad slug home', async () => {
    const link = await op(payload, 'create', 'short-links', { slug: `sweep-${word()}`, targetUrl: 'https://uni.test.invalid/sweep', kind: 'partner_course', urlTag: 'utm_source=iec' })
    for (const who of WHO) {
      const res = await raw(who, 'GET', `/go/${link.slug}`)
      expect([who, res.status, res.headers.get('location'), res.headers.get('set-cookie')]).toEqual([who, 302, 'https://uni.test.invalid/sweep?utm_source=iec', null])
      const bad = await raw(who, 'GET', '/go/no-such-link')
      expect([who, bad.status, bad.headers.get('location')]).toEqual([who, 302, '/'])
    }
  })

  it('a valid quote request and a valid sign-up are accepted from every caller, and a bad token is refused for every caller', async () => {
    for (const who of WHO) {
      const quote = await caller[who].send('POST', '/quote-requests/submit', quoteBody())
      expect([who, quote.status]).toEqual([who, 200])
      const signup = await caller[who].send('POST', '/signups/subscribe', signupBody())
      expect([who, signup.status]).toEqual([who, 200])
      for (const path of ['/signups/confirm', '/signups/unsubscribe']) {
        const res = await caller[who].send('POST', path, { token: 'not-a-token' })
        expect([who, path, res.status]).toEqual([who, path, 400])
      }
    }
    await settle()
    mail.length = 0
  })
})

describe('the public pages, each as every caller', () => {
  const pages = (): [string, (p: never) => unknown, Record<string, unknown>][] => [
    ...routes(s),
    ['/pillars/3', PillarPage, { params: { n: '3' } }],
    ['/pages/<slug>', LegalPage, { params: { slug: more.legal } }],
    ['/corporate/quote', QuotePage, { searchParams: {} }],
    ...['2', '3', '5'].map((n): [string, (p: never) => unknown, Record<string, unknown>] => [`/notify/${n}`, NotifyPage, { params: { pillar: n }, searchParams: {} }]),
    ['/notify/confirm', ConfirmPage, { searchParams: { token: 'a'.repeat(64) } }],
    ['/notify/unsubscribe', UnsubscribePage, { searchParams: { token: 'a'.repeat(64) } }],
  ]

  it('no page, the sitemap or the search shows a hidden row, an internal note or a staff field, and a signed-in person gets the same page as a visitor', async () => {
    const live = await Promise.all(pages().map(async ([path, Page, props]) => [path, await document(Page, props)] as const))
    expect(live.every(([, html]) => html.length > 500)).toBe(true)
    for (const [path, html] of live) expect(leaks(html, 'anonymous'), path).toEqual([])
    const xml = await (await sitemap()).text()
    expect(leaks(xml, 'anonymous')).toEqual([])
    for (const who of WHO) {
      const b = caller[who]
      // The pages read as the visitor whoever is signed in (src/site/data.ts), so the HTML must not depend on the cookie.
      for (const [path, Page, props] of pages()) {
        const html = await b.visit(() => document(Page, props))
        expect(html === live.find(([p]) => p === path)![1], `${path} as ${who}`).toBe(true)
      }
      expect(await b.visit(async () => (await sitemap()).text()), who).toBe(xml)
      const search = await b.send('GET', `/search?q=${s.live.course}`)
      expect([who, search.status]).toEqual([who, 200])
      expect(search.body.hits.length, who).toBe(1)
      for (const w of [...hiddenWords(), SECRET_NOTE, 'SECRET']) {
        const res = await b.send('GET', `/search?q=${w}`)
        expect(res.body.hits, `${w} as ${who}`).toEqual([])
      }
    }
  })

  it('the quote and notify pages draw a hostile "error" or "done" in the address as text, or not at all', async () => {
    const XSS = '<script>alert(1)</script>"><img src=x onerror=alert(1)>'
    for (const [Page, params] of [[QuotePage, {}], [NotifyPage, { pillar: '2' }]] as const) {
      for (const searchParams of [{ error: XSS }, { error: [XSS, 'email'] }, { done: XSS }, { error: 'a'.repeat(5000) }, { error: '__proto__', constructor: 'x' }]) {
        const html = await document(Page, { params, searchParams } as never)
        expect(html).not.toMatch(/<script/i)
        expect(html).not.toMatch(/<img[^>]*onerror/i)
      }
    }
    for (const Page of [ConfirmPage, UnsubscribePage]) {
      const html = await document(Page, { searchParams: { token: XSS, error: XSS } })
      expect(html).not.toMatch(/<script/i)
      expect(html).not.toContain(XSS)
    }
  })
})

describe('hostile input on every public form', () => {
  const post = (path: string, body: unknown) => api('POST', path, body, { ip: ip() })
  const noMail = async () => {
    await settle()
    mail.length = 0
  }
  const count = async (table: string) => (await q(payload, `SELECT count(*)::int AS n FROM ${table}`))[0].n as number
  const CONTROL = 'a\u0000b'
  const LINE = 'a\nb'

  // Each field with values the form must refuse, and the exact status it answers: 400, never 200, 429 or 500.
  const BAD_QUOTE: [string, unknown[]][] = [
    ['companyName', ['', ' ', 'a'.repeat(201), CONTROL, LINE, 123, null, [], {}, true]],
    ['contactName', ['', 'a'.repeat(101), CONTROL, LINE, 123, null, ['x'], { a: 1 }, false]],
    ['email', ['x', 'a@b', 'a b@c.de', 'a@b.co\r\nBcc: victim@test.invalid', `${'a'.repeat(300)}@test.invalid`, 123, null, [], { a: 1 }, 'a@@b.co', '<script>@x.co', 'a@b..co']],
    ['teamSize', [0, -1, 1.5, 'abc', '1e9', 100_001, '100001', null, {}, [], true, '0x10', ' ', 'NaN', 1e21]],
    ['topic', ['Nope', '', 123, null, {}, [], "'; DROP TABLE quote_requests;--", '<script>']],
    ['message', ['a'.repeat(2001), 'a\u0000b', 5, {}, [], true, 'a\u0007b']],
  ]
  it.each(BAD_QUOTE)('a quote request with a bad %s is refused with 400 and stores nothing', async (field, values) => {
    const before = await count('quote_requests')
    for (const value of values) {
      const res = await post('/quote-requests/submit', quoteBody({ [field]: value }))
      expect([field, JSON.stringify(value)?.slice(0, 40), res.status]).toEqual([field, JSON.stringify(value)?.slice(0, 40), 400])
    }
    expect(await count('quote_requests')).toBe(before)
  })

  it('"Other" needs its own text, and a whole missing body, a wrong type of body or a wrong content type are refused in the right way', async () => {
    expect((await post('/quote-requests/submit', quoteBody({ topic: 'Other', topicOther: '' }))).status).toBe(400)
    expect((await post('/quote-requests/submit', quoteBody({ topic: 'Other', topicOther: 'x'.repeat(201) }))).status).toBe(400)
    expect((await post('/quote-requests/submit', {})).status).toBe(400)
    for (const raw of ['[]', 'null', '"text"', '12', '{broken', '']) expect((await post('/quote-requests/submit', raw)).status, raw).toBe(400)
    expect((await post('/quote-requests/submit', JSON.stringify({ ...quoteBody(), message: 'x'.repeat(21_000) }))).status).toBe(400)
    const wrongType = await api('POST', '/quote-requests/submit', 'a=1', { ip: ip(), headers: { 'content-type': 'text/plain' } })
    expect(wrongType.status).toBe(415)
  })

  it('markup, SQL-like and template text is stored as the text it is and shown nowhere as markup', async () => {
    const texts = ['<script>alert(1)</script>', "'; DROP TABLE quote_requests; --", "' OR '1'='1", '${7*7} {{7*7}} %s %n', '\u202eevil', 'Zoë 李雷 😀', '%\'"\\']
    for (const t of texts) {
      const body = quoteBody({ companyName: t, contactName: t, message: t })
      expect((await post('/quote-requests/submit', body)).status, t).toBe(200)
      const [row] = await quotesOf(payload, body.email)
      expect([row.company_name, row.contact_name, row.message]).toEqual([t, t, t])
    }
    expect(await count('quote_requests')).toBeGreaterThanOrEqual(texts.length) // the table is still there
    await noMail()
  })

  it('the trap field makes a form look done and stores nothing, and a plain HTML post of hostile text redirects with an error', async () => {
    const trapped = quoteBody({ website: 'http://spam.test.invalid' })
    expect((await post('/quote-requests/submit', trapped)).status).toBe(200)
    expect(await quotesOf(payload, trapped.email)).toEqual([])
    const bad = await form('/quote-requests/submit', { ...quoteBody(), email: '<script>', teamSize: 'x' } as never)
    expect(bad.status).toBe(303)
    expect(bad.location).toMatch(/\/corporate\/quote\?error=email&error=teamSize$/)
    expect(bad.location).not.toContain('script')
    const ok = await form('/quote-requests/submit', { ...quoteBody(), teamSize: '7' } as never)
    expect(ok.location).toMatch(/\?done=1$/)
  })

  it('the form limit is real: the sixth try from one address in an hour is a 429, and a fresh address is not affected', async () => {
    const same = ip()
    const statuses: number[] = []
    for (let i = 0; i < 6; i++) statuses.push((await api('POST', '/quote-requests/submit', quoteBody({ email: 'x' }), { ip: same })).status)
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429])
    expect((await post('/quote-requests/submit', quoteBody({ email: 'x' }))).status).toBe(400)
  })

  const BAD_SIGNUP: [string, unknown[]][] = [
    ['pillar', ['1', '4', '6', '', null, {}, [], 0, 999, "2'; DROP TABLE signups;--", '<script>', true]],
    ['email', ['x', '', 'a@b', 'a b@c.de', 'a@b.co\nBcc: x@test.invalid', `${'a'.repeat(300)}@test.invalid`, 123, null, [], {}, '<script>@x.co']],
    ['isAdult', [false, 'true', 'on', 1, 0, null, [], {}, undefined]],
    ['marketingConsent', ['yes', 'true', 1, null, [], {}]],
  ]
  it.each(BAD_SIGNUP)('a notify-me sign-up with a bad %s is refused with 400 and stores nothing', async (field, values) => {
    const before = await count('signups')
    for (const value of values) {
      const body = { ...signupBody(), ...(value === undefined ? { [field]: undefined } : { [field]: value }) }
      const res = await post('/signups/subscribe', body)
      expect([field, JSON.stringify(value)?.slice(0, 40), res.status]).toEqual([field, JSON.stringify(value)?.slice(0, 40), 400])
    }
    await noMail()
    expect(await count('signups')).toBe(before)
  })

  it('notify-me answers a stranger the same as a new address, takes no hostile body, and a plain HTML post of a bad address redirects with an error', async () => {
    for (const raw of ['[]', 'null', '"x"', '{broken', '']) expect((await post('/signups/subscribe', raw)).status, raw).toBe(400)
    expect((await post('/signups/subscribe', JSON.stringify({ ...signupBody(), pad: 'x'.repeat(21_000) }))).status).toBe(400)
    const bad = await form('/signups/subscribe', { email: '<script>', pillar: '2', isAdult: 'on' })
    expect(bad.status).toBe(303)
    expect(bad.location).toMatch(/\/notify\/2\?error=email$/)
    const ok = signupBody()
    expect((await post('/signups/subscribe', ok)).status).toBe(200)
    await settle()
    expect((await signupsOf(payload, ok.email)).length).toBe(1)
    expect(mail.map((m) => m.to)).toContain(ok.email)
    mail.length = 0
  })

  it.each(['/signups/confirm', '/signups/unsubscribe'])('%s refuses anything that is not a real token with 400, and changes nothing', async (path) => {
    const real = signupBody()
    await post('/signups/subscribe', real)
    await settle()
    mail.length = 0
    const before = (await q(payload, 'SELECT count(*)::int AS n, count(confirmed_at)::int AS c FROM signups'))[0]
    for (const token of ['', 'x', 'a'.repeat(63), 'a'.repeat(65), 'A'.repeat(64), 'g'.repeat(64), `${'a'.repeat(63)}\n`, "' OR 1=1 --", '%', 123, null, [], {}, ['a'.repeat(64)], 'a'.repeat(64)]) {
      const res = await post(path, { token })
      expect([path, JSON.stringify(token)?.slice(0, 40), res.status]).toEqual([path, JSON.stringify(token)?.slice(0, 40), 400])
    }
    expect((await post(path, {})).status).toBe(400)
    expect((await q(payload, 'SELECT count(*)::int AS n, count(confirmed_at)::int AS c FROM signups'))[0]).toEqual(before)
  })

  it('search takes no hostile text to the database: it answers 400, or just what the plain words find, never 500', async () => {
    for (const q of ['', ' ', 'x'.repeat(101)]) expect((await caller.anonymous.send('GET', `/search?q=${q}`)).status, q).toBe(400)
    const found = async (text: string) => {
      const res = await caller.anonymous.send('GET', `/search?q=${encodeURIComponent(text)}`)
      expect([text, res.status]).toEqual([text, 200])
      return res.body
    }
    for (const text of ['& | ! ( ) : * <->', '\\', '\u202e', "'", '"']) expect((await found(text)).hits, text).toEqual([])
    // Not "nothing": a title may have one of these words, "Subject 1" is enough.
    for (const [text, words] of [["%'; DROP TABLE courses;--", 'drop table courses'], ['<script>alert(1)</script>', 'script alert 1'], ['%00', '00'], ['a'.repeat(100), 'A'.repeat(100)]]) expect(await found(text), text).toEqual(await found(words))
    expect((await payload.find({ collection: 'courses', limit: 1 })).totalDocs).toBeGreaterThan(0)
  })
})
