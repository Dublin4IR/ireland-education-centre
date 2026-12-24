import type { CollectionSlug, GlobalSlug, Payload, PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance, staff, withEmptySettings } from './helpers'

// G14 frame (doc 07): every collection and every operation is tried as every role,
// and the result must match this table. A new collection fails here until it is added.
// all = every row, own = only their own row, none = refused.
type Result = 'all' | 'own' | 'none'
const ROLES = ['anonymous', 'admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer', 'student', 'company'] as const
type Role = (typeof ROLES)[number]
// Students and company people sign in through `accounts` (M6), never `users`: 2-step does not apply to them.
const isAccount = (role: Role) => role === 'student' || role === 'company'
type Row = Partial<Record<Role, Result>> & { default: Result }
const OUTSIDE = { anonymous: 'none', student: 'none', company: 'none' } as const

const EXPECTED: Record<string, Record<string, Row>> = {
  users: {
    create: { default: 'none', admin: 'all' },
    read: { default: 'own', ...OUTSIDE, admin: 'all' },
    update: { default: 'own', ...OUTSIDE, admin: 'all' },
    delete: { default: 'none' },
    unlock: { default: 'none', admin: 'all' },
    readVersions: { default: 'none' },
    admin: { default: 'all', ...OUTSIDE }, // who may open the admin panel at all
  },
  // Sign-up is POST /api/accounts/sign-up (test/security.accounts.test.ts), so `create` is closed to everyone.
  accounts: {
    create: { default: 'none' },
    read: { default: 'none', admin: 'all', student: 'own', company: 'own' },
    update: { default: 'none', student: 'own', company: 'own' },
    delete: { default: 'none' },
    unlock: { default: 'none' },
    readVersions: { default: 'none' },
    admin: { default: 'none' },
  },
}
// Content (doc 07 4.2, user model 2.1): everyone reads what the public reads ('own' = only those rows),
// Admin and Editor write and see drafts and versions, only Admin deletes.
const EDITORS: Row = { default: 'none', admin: 'all', editor: 'all' }
const content = (publicRows: Result): Record<string, Row> => ({
  create: EDITORS,
  read: { default: publicRows, admin: 'all', editor: 'all' },
  update: EDITORS,
  delete: { default: 'none', admin: 'all' },
  readVersions: EDITORS,
  unlock: { default: 'none' },
})
const PUBLISHED_ONLY = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost-figures', 'essentials', 'guide-pages', 'visa-steps', 'pages']
for (const slug of PUBLISHED_ONLY) EXPECTED[slug] = content('own')
// Saving and unsaving are endpoints (G12).
EXPECTED['saved-items'] = {
  create: { default: 'none' },
  read: { default: 'none', student: 'own', company: 'own' },
  update: { default: 'none' },
  delete: { default: 'none' },
  readVersions: { default: 'none' },
  unlock: { default: 'none' },
}
// Students start, answer, send and delete through endpoints (G12); staff change only the status (field rules, tested in
// security.applications.test.ts). Company people have no applications.
const CASE_STAFF = { default: 'none', admin: 'all', adviser: 'all' } as const
EXPECTED.applications = {
  create: { default: 'none' },
  read: { ...CASE_STAFF, student: 'own' },
  update: CASE_STAFF,
  delete: { default: 'none' },
  readVersions: { default: 'none' },
  unlock: { default: 'none' },
}
EXPECTED['application-events'] = { ...EXPECTED.applications, update: { default: 'none' } }
// Written only by endpoints (G12, 4.10), and students read through endpoints too: test/security.portal.test.ts.
const CLOSED = { create: { default: 'none' }, update: { default: 'none' }, delete: { default: 'none' }, readVersions: { default: 'none' }, unlock: { default: 'none' } } as const
// Students and case staff upload (the rows are checked further in test/security.documents.test.ts); deleting is an
// endpoint (G12); nobody changes a row. With uploads off, `create` is closed to all (test/security.documentsOff.test.ts).
EXPECTED['student-documents'] = { ...CLOSED, create: { ...CASE_STAFF, student: 'all' }, read: { ...CASE_STAFF, student: 'own' } }
EXPECTED['consultation-slots'] = { ...CLOSED, read: { default: 'none', admin: 'all', adviser: 'own' } }
EXPECTED.messages = { ...CLOSED, read: { default: 'none', admin: 'all', adviser: 'all' } }
EXPECTED.media = content('own') // the logos of public partners that gave permission: security.imageAccess.test.ts
EXPECTED['short-links'] = content('none')
// G13: the only operations open without signing in. Checked against the config below.
const PUBLIC_OPS = [...PUBLISHED_ONLY, 'media'].map((slug) => `${slug}.read`)

// Payload's and the 2-step add-on's own collections, listed so a change to their rules shows up here.
const STAFF: Row = { default: 'all', ...OUTSIDE }
const OWN: Row = { default: 'own', ...OUTSIDE }
const NONE: Row = { default: 'none' }
// `unlock` only does anything on login collections; these are not, so their open `unlock` is inert.
EXPECTED['totp-attempts'] = { create: NONE, read: NONE, update: NONE, delete: NONE, unlock: STAFF }
EXPECTED['payload-jobs'] = { create: NONE, read: NONE, update: NONE, delete: NONE, readVersions: NONE, unlock: NONE } // locked in payload.config.ts
EXPECTED['payload-kv'] = { create: NONE, read: NONE, update: NONE, delete: NONE, unlock: STAFF }
EXPECTED['payload-migrations'] = { create: NONE, read: NONE, update: NONE, delete: NONE, unlock: NONE } // locked in payload.config.ts
EXPECTED['payload-preferences'] = { create: STAFF, read: OWN, update: OWN, delete: OWN, unlock: STAFF }
EXPECTED['payload-locked-documents'] = { create: STAFF, read: STAFF, update: STAFF, delete: STAFF, readVersions: STAFF, unlock: STAFF }

// Globals: read, update, readVersions (G14). Nothing here is open to staff before 2-step, except what the public sees too.
const ADMIN: Row = { default: 'none', admin: 'all' }
// Leads (doc 07 4.3, 4.10): written only by the form endpoints, read by Admin and Sales (quotes) or Admin alone (sign-ups),
// never deleted one by one (G12). Sales and Admin change a quote's status; nobody changes a sign-up.
const SALES_AND_ADMIN: Row = { default: 'none', admin: 'all', sales: 'all' }
EXPECTED['quote-requests'] = { create: NONE, read: SALES_AND_ADMIN, update: SALES_AND_ADMIN, delete: NONE, readVersions: NONE, unlock: NONE }
EXPECTED.signups = { create: NONE, read: ADMIN, update: NONE, delete: NONE, readVersions: NONE, unlock: NONE }
// Company accounts (doc 07 4.4, 4.10, M10): made and changed only by the endpoints in src/companies/endpoints.ts, which hold
// the last-admin rule; never deleted one by one (G12). Sales and Admin read both and change a company's name and switches.
// Company people get nothing here: their pages and endpoints look up their own membership (security.companies.test.ts).
EXPECTED.companies = { create: NONE, read: SALES_AND_ADMIN, update: SALES_AND_ADMIN, delete: NONE, readVersions: NONE, unlock: NONE }
EXPECTED['company-members'] = { create: NONE, read: SALES_AND_ADMIN, update: NONE, delete: NONE, readVersions: NONE, unlock: NONE }

const EXPECTED_GLOBALS: Record<string, Record<string, Row>> = {
  'site-settings': { read: { default: 'all' }, update: ADMIN, readVersions: ADMIN }, // the status list has its own rule, tested below
  'retention-settings': { read: ADMIN, update: ADMIN, readVersions: ADMIN },
}
const PUBLIC_GLOBAL_READS = ['site-settings'] // opted out of the 2-step wrapper (G13)

// Rules Payload leaves outside the 2-step wrapper (filled in below after review).
const UNWRAPPED: Record<string, Result> = {
  'totp-attempts.unlock': 'all',
  'payload-kv.unlock': 'all',
  'payload-preferences.unlock': 'all',
  'users.admin': 'all', // staff must reach the panel to set up or enter 2-step; it then redirects (proxy.ts)
}

const asResult = (r: unknown): Result => (r === true ? 'all' : r ? 'own' : 'none')

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

// Three 2-step states for staff: passed this session, never set up (forceSetup), set up but no code yet.
type State = 'verified' | 'not-enrolled' | 'no-code'
const userFor = (role: Role, state: State) => {
  if (role === 'anonymous') return null
  if (role === 'student' || role === 'company') return { id: crypto.randomUUID(), collection: 'accounts', kind: role }
  const u = staff(crypto.randomUUID(), role, state === 'verified')
  return state === 'no-code' ? { ...u, hasTotp: true } : u
}

// Without 2-step passed, staff keep only what the admin screens need: from Payload, their own
// preferences and reading edit locks; while never set up, also their own users row (for `me`).
const OPEN_WITHOUT_CODE: Record<string, Result> = {
  'payload-preferences.create': 'all',
  'payload-preferences.read': 'own',
  'payload-preferences.update': 'own',
  'payload-preferences.delete': 'own',
  'payload-locked-documents.read': 'all',
  ...UNWRAPPED,
}
const OPEN_NOT_ENROLLED: Record<string, Result> = { ...OPEN_WITHOUT_CODE, 'users.read': 'own' }

const check = async (slug: string, table: Record<string, Row>, state: State) => {
  const access = payload.collections[slug as CollectionSlug].config.access as Record<string, unknown>
  const ops = Object.keys(access).filter((op) => typeof access[op] === 'function')
  // Every rule in the built config must be in the table, so no operation is skipped silently.
  expect(ops.sort(), `${slug}: operations in config vs table`).toEqual(Object.keys(table).sort())
  for (const [op, row] of Object.entries(table)) {
    for (const role of ROLES) {
      const req = { user: userFor(role, state), payload } as unknown as PayloadRequest
      const got = asResult(await (access[op] as (a: unknown) => unknown)({ req }))
      const open = state === 'not-enrolled' ? OPEN_NOT_ENROLLED : OPEN_WITHOUT_CODE
      const isPublic = role === 'anonymous' && PUBLIC_OPS.includes(`${slug}.${op}`)
      const want =
        state === 'verified' || isAccount(role) || isPublic
          ? (row[role] ?? row.default)
          : role === 'anonymous'
            ? 'none'
            : (open[`${slug}.${op}`] ?? 'none')
      expect(got, `${slug}.${op} as ${role} (${state})`).toBe(want)
    }
  }
}

it('every collection and global is in the expected table', () => {
  expect(Object.keys(payload.collections).sort()).toEqual(Object.keys(EXPECTED).sort())
  expect(payload.config.globals.map((g) => g.slug).sort()).toEqual(Object.keys(EXPECTED_GLOBALS).sort())
})

it('every role gets exactly its expected access to every global, in each 2-step state', async () => {
  for (const global of payload.config.globals) {
    const table = EXPECTED_GLOBALS[global.slug]
    const access = global.access as Record<string, (a: unknown) => unknown>
    expect(Object.keys(access).filter((op) => typeof access[op] === 'function').sort(), global.slug).toEqual(Object.keys(table).sort())
    for (const [op, row] of Object.entries(table)) {
      const open = op === 'read' && PUBLIC_GLOBAL_READS.includes(global.slug)
      for (const role of ROLES) {
        for (const state of ['verified', 'not-enrolled', 'no-code'] as const) {
          const req = { user: userFor(role, state), payload } as unknown as PayloadRequest
          const want = state === 'verified' || open || isAccount(role) ? (row[role] ?? row.default) : 'none'
          expect(asResult(await access[op]({ req })), `${global.slug}.${op} as ${role} (${state})`).toBe(want)
        }
      }
    }
  }
})

it('everyone reads the company details, and only verified staff see the application statuses', () =>
  withEmptySettings(payload, async (req) => {
    const applicationStatuses = [{ key: 'in_review', label: 'In review', isClosing: false }]
    await payload.updateGlobal({ slug: 'site-settings', data: { companyName: 'Example Ltd', applicationStatuses }, req })
    for (const role of ROLES) {
      for (const state of ['verified', 'not-enrolled', 'no-code'] as const) {
        const site = await payload.findGlobal({ slug: 'site-settings', req, user: userFor(role, state) as never, overrideAccess: false })
        expect(site.companyName).toBe('Example Ltd')
        const sees = state === 'verified' && role !== 'anonymous' && !isAccount(role)
        expect(JSON.stringify(site).includes('in_review'), `${role} (${state})`).toBe(sees)
      }
    }
  }))

it('the global rules hold in real reads and writes', async () => {
  for (const role of ROLES) {
    for (const state of ['verified', 'not-enrolled', 'no-code'] as const) {
      const as = { user: userFor(role, state) as never, overrideAccess: false }
      const label = `${role} (${state})`
      const admin = role === 'admin' && state === 'verified'
      const allowed = async (p: Promise<unknown>) => p.then(() => true, () => false)
      expect(await allowed(payload.findGlobal({ slug: 'retention-settings', ...as })), label).toBe(admin)
      for (const slug of Object.keys(EXPECTED_GLOBALS) as GlobalSlug[]) {
        expect(await allowed(payload.findGlobalVersions({ slug, ...as })), `${slug} versions as ${label}`).toBe(admin)
        if (!admin) expect(await allowed(payload.updateGlobal({ slug, data: {}, ...as })), `${slug} update as ${label}`).toBe(false)
      }
    }
  }
})

it('only the listed operations opt out of the 2-step wrapper (G13)', () => {
  const optedOut = Object.entries(payload.collections).flatMap(([slug, { config }]) => {
    const off = config.custom?.totp?.disableAccessWrapper ?? {}
    return off === true ? [`${slug}.*`] : Object.keys(off).filter((op) => off[op]).map((op) => `${slug}.${op}`)
  })
  expect(optedOut.sort()).toEqual([...PUBLIC_OPS].sort())
})

it('every role gets exactly its expected access, with 2-step passed', async () => {
  for (const [slug, table] of Object.entries(EXPECTED)) await check(slug, table, 'verified')
})

it('staff who have not passed 2-step are refused everywhere except reading their own row (forceSetup, D-130)', async () => {
  for (const [slug, table] of Object.entries(EXPECTED)) {
    await check(slug, table, 'not-enrolled')
    await check(slug, table, 'no-code')
  }
})

it('a non-admin cannot give themselves a role', async () => {
  const me = await payload.create({
    collection: 'users',
    data: { name: 's', role: 'sales', email: `self-${crypto.randomUUID()}@test.invalid`, password: 'not-a-real-password-1' },
  })
  const after = await payload.update({
    collection: 'users',
    id: me.id,
    data: { role: 'admin' },
    user: { ...staff(me.id, 'sales'), collection: 'users' },
    overrideAccess: false,
  })
  expect(after.role).toBe('sales')
})

it('the admin preferences routes refuse anyone who is not staff', async () => {
  const { endpoints } = payload.collections['payload-preferences'].config
  if (!endpoints) throw new Error('payload-preferences has no endpoints')
  expect(endpoints.filter((e) => e.path === '/:key').map((e) => e.method).sort()).toEqual(['delete', 'get', 'post'])
  for (const e of endpoints) {
    for (const role of ['anonymous', 'student', 'company'] as const) {
      const req = { user: userFor(role, 'verified'), payload, routeParams: { key: 'x' } } as unknown as PayloadRequest
      expect((await e.handler(req)).status, `${e.method} as ${role}`).toBe(403)
    }
  }
})
