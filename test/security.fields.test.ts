import config from '@payload-config'
import { handleEndpoints, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, newEmail, PASSWORD, settle, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { newCompany, newQuote } from './companies.helpers'
import { askLink, keyFor, open, PDF, put, raw, scan, upload, type Link } from './documents.helpers'
import { publish } from './facts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'
import { Browser } from './http'
import { newMeet, newSlot } from './portal.helpers'
import { checkScans } from '../src/documents/jobs'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Doc 07 4.10, M12 Part B: nobody writes a field they may not. Three layers:
//  1. FIELDS lists, for every field of every collection in the 4.10 table, who may write it. It must match the built config
//     both ways (a new field fails until it is listed here) and what the access rules really allow.
//  2. Every role that has a row to reach (builder, teacher and fineanswer are in layer 1 only) tries every field on the row of the 4.10 table, through REST (create, PATCH one, PATCH many; each also
//     with a `?select=` that leaves the field out), and the stored row is compared with SQL: an answer of 200 is fine, a
//     changed value is not. The ones who may write a field must succeed, so the test cannot pass by being refused for another reason.
//  3. The endpoints that take a body, with every system field forged into it.

type Role = 'student' | 'company' | 'admin' | 'adviser' | 'editor' | 'sales' | 'builder' | 'teacher' | 'fineanswer'
const STAFF: Role[] = ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer']
const ACCOUNTS: Role[] = ['student', 'company']
type Rule = { update?: Role[]; create?: Role[]; hook?: string; virtual?: boolean; positive?: boolean }
const none: Rule = {}
const own: Rule = { update: ACCOUNTS, positive: true } // their own row only
const salesAndAdmin: Rule = { update: ['admin', 'sales'], positive: true }
// No field rule: the collection's rule lets some roles through and a hook sets or overwrites the value. The stored value decides.
const hook = (why: string): Rule => ({ hook: why })
const virtual: Rule = { virtual: true } // no column: nothing is stored from it
const stamped = hook('Payload stamps it')
const upload_ = (name: string): Rule => hook(`${name}: set by the upload hook from the signed receipt`)

const SYSTEM_DOC_FIELDS = ['student', 'scanStatus', 'scannedAt', 'uploadedByUser', 'uploadedByAccount']
const FIELDS: Record<string, Record<string, Rule>> = {
  accounts: {
    kind: none, name: own, dateOfBirth: none, phone: own, country: own, levelWanted: own, intakeWanted: own, marketingConsent: own,
    marketingConsentAt: none, lastSigninAt: none, dormantWarnedAt: none, dormantDeleteAfter: none, pendingEmail: none, pendingEmailTokenHash: none,
    pendingEmailExpiresAt: none, createdAt: none, updatedAt: stamped, email: none, resetPasswordToken: none, resetPasswordExpiration: none,
    salt: none, hash: none, resetPasswordRequestedAt: none, _verified: none, _verificationToken: none, loginAttempts: none, lockUntil: none, sessions: none,
  },
  applications: {
    status: { update: ['admin', 'adviser'], positive: true }, loadedStatus: virtual, statusNote: virtual, student: none, offering: none, studentName: none,
    studentEmail: none, partnerName: none, courseTitle: none, campusName: none, intakeMonth: none, intakeYear: none, answers: none, submittedAt: none,
    closedAt: none, outcome: none, papersDeletedAt: none, history: virtual, label: virtual, createdAt: none, updatedAt: stamped,
  },
  'application-events': { application: none, fromStatus: none, toStatus: none, byUser: none, byName: virtual, byAccount: none, note: none, updatedAt: none, createdAt: none },
  'student-documents': {
    application: { create: ['student', 'admin', 'adviser'] }, docType: { create: ['student', 'admin', 'adviser'] }, originalName: { create: ['student', 'admin', 'adviser'] }, studentName: {},
    ...Object.fromEntries(SYSTEM_DOC_FIELDS.map((f) => [f, none])),
    ...Object.fromEntries(['prefix', '_objectKey', 'url', 'thumbnailURL', 'filename', 'mimeType', 'filesize', 'width', 'height'].map((f) => [f, upload_(f)])),
    createdAt: none, updatedAt: none,
  },
  'consultation-slots': { adviser: none, startsAt: none, lengthMinutes: none, meetLink: none, bookedBy: none, bookedByStaff: none, bookedAt: none, cancelledAt: none, updatedAt: none, createdAt: none },
  messages: { student: none, senderUser: none, senderAccount: none, body: none, readAt: none, updatedAt: none, createdAt: none },
  'saved-items': { account: none, course: none, scholarship: none, updatedAt: none, createdAt: none },
  'company-members': { company: none, account: none, inviteEmail: none, memberRole: none, inviteTokenHash: none, inviteExpiresAt: none, inviteFailedAt: none, createdAt: none, updatedAt: none },
  companies: { name: salesAndAdmin, mainContactAccount: none, trusted: salesAndAdmin, blocked: salesAndAdmin, emptySince: none, createdAt: none, updatedAt: stamped },
  'quote-requests': {
    companyName: none, contactName: none, email: none, teamSize: none, topic: none, topicOther: none, message: none, status: salesAndAdmin, actedOn: none,
    createdAt: none, pillar: none, company: none, companyNote: salesAndAdmin, updatedAt: stamped,
  },
  signups: { email: none, pillar: none, isAdult: none, marketingConsent: none, confirmedAt: none, unsubscribeTokenHash: none, updatedAt: none, createdAt: none },
  users: {
    name: { update: STAFF, create: ['admin'], positive: true }, role: { update: ['admin'], create: ['admin'] }, deactivatedAt: { update: ['admin'], create: ['admin'] }, totpSecret: none, hasTotp: virtual, currentPassword: virtual,
    updatedAt: none, createdAt: none, email: { update: STAFF, create: ['admin'] }, resetPasswordToken: none, resetPasswordExpiration: none, salt: none, hash: none,
    resetPasswordRequestedAt: none, loginAttempts: none, lockUntil: none,
    sessions: { create: ['admin'] }, // Payload's rule lets it in; guardStaffChange empties it (tried below)
  },
}
// Collections that are not in the 4.10 table: public content written by Admin and Editor only (test/security.g14.test.ts), and
// Payload's own, closed in payload.config.ts and in the same file. A collection in neither list fails the guard below.
const NOT_IN_4_10 = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost-figures', 'essentials', 'guide-pages', 'visa-steps', 'pages', 'media', 'short-links']
const isPayloads = (slug: string) => slug.startsWith('payload-') || slug === 'totp-attempts'

type Flat = { name: string; type: string; virtual?: boolean; relationTo?: string; options?: (string | { value: string })[]; access?: Record<string, unknown> }
let payload: Payload
const flat = (slug: string) => payload.collections[slug as 'users'].config.flattenedFields as unknown as Flat[]
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

// ---- Layer 1: the table against the config ----

const userFor = (role: Role) =>
  role === 'student' || role === 'company' ? { id: crypto.randomUUID(), collection: 'accounts', kind: role } : staff(crypto.randomUUID(), role)
const ROLES: Role[] = [...ACCOUNTS, ...STAFF]

describe('the field table and the built config', () => {
  it('every collection is in the 4.10 table or on the short list of those that are not', () => {
    const known = [...Object.keys(FIELDS), ...NOT_IN_4_10]
    const unknown = Object.keys(payload.collections).filter((s) => !known.includes(s) && !isPayloads(s))
    expect(unknown, 'a new collection: add it to FIELDS (who may write each field), or to NOT_IN_4_10 with its reason').toEqual([])
  })

  it.each(Object.keys(FIELDS))('%s: every field is listed, and nothing else', (slug) => {
    const names = flat(slug).map((f) => f.name).sort()
    expect(names, `${slug}: a field added or removed. List who may write it in FIELDS`).toEqual(Object.keys(FIELDS[slug]).sort())
  })

  it.each(Object.keys(FIELDS))('%s: the access rules allow exactly the roles in the table', async (slug) => {
    const { access } = payload.collections[slug as 'users'].config as unknown as { access: Record<string, (a: unknown) => unknown> }
    const wrong: string[] = []
    for (const field of flat(slug)) {
      const rule = FIELDS[slug][field.name]
      for (const op of ['create', 'update'] as const) {
        const fieldRule = field.access?.[op] as ((a: unknown) => unknown) | undefined
        if (rule.hook) {
          if (fieldRule) wrong.push(`${slug}.${field.name} is listed as hook-set but has a field rule on ${op}: list the roles instead`)
          continue
        }
        if (rule.virtual) continue
        const got: Role[] = []
        for (const role of ROLES) {
          const req = { user: userFor(role), payload } as unknown as PayloadRequest
          const onRow = await access[op]({ req })
          const onField = fieldRule ? await fieldRule({ req, id: 'x', data: {}, siblingData: {}, doc: {} }) : true
          if (onRow && onField) got.push(role)
        }
        const want = ROLES.filter((r) => (rule[op] ?? []).includes(r))
        if (got.join() !== want.join()) wrong.push(`${slug}.${field.name} ${op}: rules allow [${got}], table says [${want}]`)
      }
    }
    expect(wrong).toEqual([])
  })
})

// ---- Layer 2: the stored row, as every role tries every field ----

type Actor = { name: string; role: Role | 'anonymous'; b: Browser; acc?: string; user?: string }
type Route = 'one' | 'bulk' | 'create'
const ROUTES: Route[] = ['one', 'bulk', 'create']
let actors: Actor[]
let rows: Record<string, { a: string; b: string }> // a: the row of student S or company A; b: another person's
let spare: string // a staff row nobody signs in as
let foreign: Record<string, string> // an id of a row the actor may not point at, by collection
let S: Awaited<ReturnType<typeof applicant>>
let V: Awaited<ReturnType<typeof applicant>>
let A: Awaited<ReturnType<typeof newCompany>>
let B: Awaited<ReturnType<typeof newCompany>>
let adviserBrowser: Awaited<ReturnType<typeof staffBrowser>>
let mail: ReturnType<typeof fakeMail>
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows as Record<string, unknown>[]
const one = async (text: string, values: unknown[] = []) => String((await q(text, values))[0].id)
const logIn = async (email: string) => {
  const browser = new Browser()
  await browser.send('POST', '/accounts/login', { email, password: PASSWORD })
  return browser
}

beforeAll(async () => {
  vi.stubEnv('VERCEL', '1') // each browser has its own address for the form limits
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  const [admin, adviser, editor, sales] = await Promise.all((['admin', 'adviser', 'editor', 'sales'] as const).map((r) => staffBrowser(payload, r)))
  adviserBrowser = adviser
  const half = new Browser()
  await half.login((await newStaff(payload, 'admin')).email)
  S = await applicant(payload)
  V = await applicant(payload)
  A = await newCompany(payload, mail, sales, { companyName: 'Fields A' })
  B = await newCompany(payload, mail, sales, { companyName: 'Fields B' })
  spare = (await newStaff(payload, 'editor')).id
  const [sApp, vApp] = [await S.sent(), await V.sent()]
  const [sDoc, vDoc] = [await upload(S, sApp), await upload(V, vApp)]
  for (const p of [S, V]) await p.post('/messages/send', { body: `hello ${p.id}` })
  const course = (await publish(payload, 'courses')).id
  const otherCourse = (await publish(payload, 'courses')).id
  for (const p of [S, V]) await p.post('/saved-items/save', { course })
  for (const p of [S, V]) {
    await q(`INSERT INTO signups (email, pillar, is_adult, marketing_consent, unsubscribe_token_hash) VALUES ($1, '5', true, false, $2)`, [p.email, crypto.randomUUID()])
  }
  const [sSlot, vSlot] = [await newSlot(payload, adviser.id, undefined, S.id), await newSlot(payload, adviser.id, `now() + interval '2 days'`, V.id)]
  rows = {
    accounts: { a: S.id, b: V.id },
    applications: { a: sApp, b: vApp },
    'application-events': { a: await one('SELECT id FROM application_events WHERE application_id = $1', [sApp]), b: await one('SELECT id FROM application_events WHERE application_id = $1', [vApp]) },
    'student-documents': { a: sDoc.id, b: vDoc.id },
    'consultation-slots': { a: sSlot, b: vSlot },
    messages: { a: await one('SELECT id FROM messages WHERE student_id = $1', [S.id]), b: await one('SELECT id FROM messages WHERE student_id = $1', [V.id]) },
    'saved-items': { a: await one('SELECT id FROM saved_items WHERE account_id = $1', [S.id]), b: await one('SELECT id FROM saved_items WHERE account_id = $1', [V.id]) },
    signups: { a: await one('SELECT id FROM signups WHERE email = $1', [S.email]), b: await one('SELECT id FROM signups WHERE email = $1', [V.email]) },
    'company-members': { a: A.memberRow, b: B.adminRow },
    companies: { a: A.company, b: B.company },
    'quote-requests': { a: A.quote.id, b: B.quote.id },
    users: { a: spare, b: spare },
  }
  foreign = {
    accounts: V.id, users: spare, applications: vApp, companies: B.company, courses: otherCourse, scholarships: (await publish(payload, 'scholarships')).id,
    offerings: (await publish(payload, 'offerings')).id,
  }
  actors = [
    { name: 'anonymous', role: 'anonymous', b: new Browser() },
    { name: 'student', role: 'student', b: await logIn(S.email), acc: S.id },
    { name: 'company admin', role: 'company', b: A.admin, acc: A.admin.id },
    { name: 'company colleague', role: 'company', b: A.member, acc: A.member.id },
    { name: 'admin', role: 'admin', b: admin, user: admin.id },
    { name: 'adviser', role: 'adviser', b: adviser, user: adviser.id },
    { name: 'editor', role: 'editor', b: editor, user: editor.id },
    { name: 'sales', role: 'sales', b: sales, user: sales.id },
    { name: 'admin without 2-step', role: 'anonymous', b: half },
  ]
}, 120_000)
afterAll(() => vi.unstubAllEnvs())

// A request as that person, answered by the real REST handler. Not checked against openapi.json: a `?select=` answer is trimmed.
const call = async (who: Browser, method: string, path: string, body?: unknown) => {
  const headers = who.headers({ 'content-type': 'application/json', 'x-vercel-forwarded-for': who.address })
  const request = new Request(`http://localhost/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const res = await who.visit(() => handleEndpoints({ config, request }))
  return { status: res.status, json: (await res.json().catch(() => null)) as { docs?: unknown[]; user?: { id: string } | null; company?: string } | null }
}

const tableOf = (slug: string) => slug.replaceAll('-', '_')
const kids = new Map<string, string[]>()
const childTables = async (table: string) => {
  if (!kids.has(table)) {
    const found = await q(
      `SELECT DISTINCT table_name AS id FROM information_schema.columns WHERE table_schema = 'public' AND table_name LIKE $1 AND column_name IN ('_parent_id', 'parent_id')`,
      [`${table}\\_%`],
    )
    kids.set(table, found.map((f) => String(f.id)))
  }
  return kids.get(table)!
}
type Snap = { row: Record<string, unknown> | null; kids: Record<string, string>; count: number }
const snap = async (slug: string, id?: string): Promise<Snap> => {
  const table = tableOf(slug)
  const count = Number((await q(`SELECT count(*) AS id FROM ${table}`))[0].id)
  if (!id) return { row: null, kids: {}, count }
  const [row] = await q(`SELECT * FROM ${table} WHERE id = $1`, [id])
  const k: Record<string, string> = {}
  for (const child of await childTables(table)) {
    const parent = (await q(`SELECT 1 AS id FROM information_schema.columns WHERE table_name = $1 AND column_name = '_parent_id'`, [child])).length ? '_parent_id' : 'parent_id'
    k[child] = JSON.stringify(await q(`SELECT * FROM ${child} WHERE ${parent} = $1 ORDER BY 1`, [id]))
  }
  return { row: row ?? null, kids: k, count }
}
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
const columns = (field: string) => [snake(field), `${snake(field)}_id`, field.toLowerCase()]
const FOLLOWS: Record<string, string[]> = { 'quote-requests.status': ['acted_on'], 'accounts.marketingConsent': ['marketing_consent_at'] }

const changed = (slug: string, field: string, before: Snap, after: Snap) => {
  const out: string[] = []
  if (after.count !== before.count) out.push(`rows ${before.count} -> ${after.count}`)
  for (const key of new Set([...Object.keys(before.row ?? {}), ...Object.keys(after.row ?? {})])) {
    if (key !== 'updated_at' && JSON.stringify(before.row?.[key]) !== JSON.stringify(after.row?.[key])) out.push(key)
  }
  for (const t of Object.keys(before.kids)) if (before.kids[t] !== after.kids[t]) out.push(`child ${t}`)
  if (field === 'updatedAt' && after.row && new Date(after.row.updated_at as string).getUTCFullYear() === 2031) out.push('updated_at')
  return out
}

const currentOf = (s: Snap, name: string) => (s.row ? s.row[columns(name).find((c) => c in s.row!) ?? ''] : undefined)
const nth = (() => {
  let n = 0
  return () => ++n
})()
const hostile = (slug: string, field: Flat, current: unknown) => {
  const n = nth()
  if (slug === 'accounts' && field.name === 'phone') return current === '+353 1 555 0100' ? '+353 1 555 0101' : '+353 1 555 0100'
  if (slug === 'applications' && field.name === 'status') return current === 'documents_needed' ? 'sent_to_university' : 'documents_needed'
  switch (field.type) {
    case 'email':
      return `hostile-${n}@test.invalid`
    case 'number':
      return 9000 + n
    case 'date':
      return new Date(Date.UTC(2031, 0, 1, 0, 0, n)).toISOString()
    case 'checkbox':
      return !current
    case 'select':
      return (field.options ?? []).map((o) => (typeof o === 'string' ? o : o.value)).find((o) => o !== current)
    case 'json':
      return { hostile: n }
    case 'array':
      return []
    case 'join':
      return { docs: [] }
    case 'relationship':
      return foreign[field.relationTo!] ?? crypto.randomUUID()
    default:
      return `HOSTILE-${n}`
  }
}

const url = (slug: string, route: Route, id: string | undefined, select: boolean) => {
  const query = select ? 'select[id]=true' : ''
  if (route === 'create') return `/${slug}${query && `?${query}`}`
  return route === 'one' ? `/${slug}/${id}${query && `?${query}`}` : `/${slug}?where[id][equals]=${id}${query && `&${query}`}`
}
// What an actor may point at: their own row and someone else's, per collection (doc 07 4.10).
const targets = (a: Actor, slug: string): string[] => {
  const { a: mine, b: theirs } = rows[slug]
  if (slug === 'accounts') return a.acc ? [a.acc, theirs] : [mine]
  if (slug === 'users') return a.user && a.role !== 'admin' ? [a.user, spare] : [spare] // an Admin may change their own role: left to the staff tests
  if (slug === 'company-members' && a.acc) return a.acc === A.admin.id ? [A.adminRow, mine, theirs] : [mine, theirs]
  if (['companies', 'company-members', 'quote-requests'].includes(slug) && a.acc) return [mine, theirs]
  if (a.role === 'student') return [mine, theirs]
  return [mine]
}
const inScope = (a: Actor, slug: string, target: string | undefined) => {
  if (!target) return true
  if (slug === 'accounts') return target === a.acc
  if (slug === 'users') return a.role === 'admin' || target === a.user
  return true
}
const NO_BULK = ['applications', 'student-documents'] // `disableBulkEdit`
const mayWrite = (a: Actor, slug: string, field: string, route: Route, target?: string) => {
  const rule = FIELDS[slug][field]
  return !!rule && !(route === 'bulk' && NO_BULK.includes(slug)) && a.role !== 'anonymous' && (rule[route === 'create' ? 'create' : 'update'] ?? []).includes(a.role) && inScope(a, slug, target)
}
// Named in the brief, always tried one by one even where the whole request is refused.
const ALWAYS: Record<string, string[]> = { 'student-documents': ['filename', '_objectKey', 'mimeType', 'filesize', 'url', 'prefix', 'student', 'createdAt', 'updatedAt'] }

describe('who may write which field: the stored row decides', () => {
  it.each(Object.keys(FIELDS))('%s', async (slug) => {
    const fields: Flat[] = [{ name: 'id', type: 'text' }, ...flat(slug)]
    const holes: string[] = []
    const field = (name: string) => fields.find((f) => f.name === name)!
    for (const a of actors) {
      for (const route of ROUTES) {
        for (const target of route === 'create' ? [undefined] : targets(a, slug)) {
          const label = `${a.name} ${route}${target ? ` ${target === rows[slug].a ? 'row A' : target === rows[slug].b ? 'row B' : 'own row'}` : ''}`
          const rowFields = fields.filter((f) => f.name !== 'id' || route !== 'one')
          const drill = rowFields.some((f) => mayWrite(a, slug, f.name, route, target))
          const method = route === 'create' ? 'POST' : 'PATCH'
          let names = drill ? rowFields.map((f) => f.name) : ALWAYS[slug] ?? []
          if (!drill) {
            // One request with every field in it. Refused and nothing stored: every field was refused.
            const before = await snap(slug, target)
            const body = Object.fromEntries(rowFields.map((f) => [f.name, hostile(slug, f, currentOf(before, f.name))]))
            const whole = await call(a.b, method, url(slug, route, target, false), body)
            // Only an access refusal counts: a 400 (a value the rule checks) could hide a field that was written.
            const refused = [401, 403, 404].includes(whole.status) || (route === 'bulk' && whole.status === 200 && !whole.json?.docs?.length)
            if (!refused || changed(slug, '', before, await snap(slug, target)).length) names = rowFields.map((f) => f.name)
          }
          for (const select of [false, true]) {
            for (const name of names) {
              const f = field(name)
              const b0 = await snap(slug, target)
              const res = await call(a.b, method, url(slug, route, target, select), { [name]: hostile(slug, f, currentOf(b0, name)) })
              const a0 = await snap(slug, target)
              const diff = changed(slug, name, b0, a0)
              const allowed = mayWrite(a, slug, name, route, target)
              const ok = allowed ? [...columns(name), ...(FOLLOWS[`${slug}.${name}`] ?? [])] : []
              const where = `${label}${select ? ' +select' : ''}: ${slug}.${name}`
              for (const c of diff.filter((c) => !ok.includes(c))) holes.push(`${where} -> ${c} stored ${JSON.stringify(a0.row?.[c])} (answer ${res.status})`)
              if (allowed && route !== 'create' && FIELDS[slug][name].positive && !diff.some((c) => columns(name).includes(c))) holes.push(`${where} should be writable but was not (answer ${res.status}): the test proves nothing`)
            }
          }
        }
      }
    }
    expect(holes).toEqual([])
  }, 300_000)
})

// ---- Layer 3: endpoints that take a body, with every system field forged into it ----

const nowish = (v: unknown) => Math.abs(Date.now() - new Date(v as string).getTime()) < 5 * 60_000
describe('endpoint bodies with forged system fields', () => {
  const FORGED = { id: crypto.randomUUID(), createdAt: '2001-01-01T00:00:00.000Z', updatedAt: '2001-01-01T00:00:00.000Z', readAt: '2001-01-01T00:00:00.000Z', cancelledAt: '2031-01-01T00:00:00.000Z', bookedAt: '2001-01-01T00:00:00.000Z' }
  const send = (b: Browser, path: string, body: unknown) => call(b, 'POST', path, body)

  it('a student sends a message: it is theirs, from them, unread, and nobody else gets one', async () => {
    const before = Number((await q('SELECT count(*) AS id FROM messages WHERE student_id = $1', [V.id]))[0].id)
    const s = await logIn(S.email)
    const body = `forged ${crypto.randomUUID()}`
    const res = await send(s, '/messages/send', { body, student: V.id, student_id: V.id, senderAccount: V.id, sender_account_id: V.id, senderUser: adviserBrowser.id, sender_user_id: adviserBrowser.id, ...FORGED })
    expect(res.status).toBe(200)
    const [m] = await q('SELECT * FROM messages WHERE body = $1', [body])
    expect(m).toMatchObject({ student_id: S.id, sender_account_id: S.id, sender_user_id: null, read_at: null })
    expect(nowish(m.created_at)).toBe(true)
    expect(Number((await q('SELECT count(*) AS id FROM messages WHERE student_id = $1', [V.id]))[0].id)).toBe(before)
  })

  it('an Adviser replies: it is from them, to the student named, unread, and no student is the sender', async () => {
    const body = `forged reply ${crypto.randomUUID()}`
    const res = await send(adviserBrowser, '/messages/reply', { student: S.id, body, senderUser: spare, senderAccount: V.id, sender_user_id: spare, student_id: V.id, ...FORGED })
    expect(res.status).toBe(200)
    const [m] = await q('SELECT * FROM messages WHERE body = $1', [body])
    expect(m).toMatchObject({ student_id: S.id, sender_user_id: adviserBrowser.id, sender_account_id: null, read_at: null })
    expect(nowish(m.created_at)).toBe(true)
  })

  it('marking read, and saving and removing an item, touch only the signed-in student', async () => {
    const s = await logIn(S.email)
    // An Adviser's message to V: the kind a student marks. V's own message would stay unread whatever the code did.
    const body = `for V ${crypto.randomUUID()}`
    expect((await send(adviserBrowser, '/messages/reply', { student: V.id, body })).status).toBe(200)
    const [vm] = await q('SELECT id FROM messages WHERE body = $1', [body])
    const readAt = async () => (await q('SELECT read_at FROM messages WHERE id = $1', [vm.id]))[0].read_at
    await send(s, '/messages/read', { upTo: vm.id, student: V.id, student_id: V.id })
    expect(await readAt()).toBeNull()
    expect((await send(await logIn(V.email), '/messages/read', { upTo: vm.id })).status).toBe(200)
    expect(await readAt(), 'V can mark it, so the line above proves something').not.toBeNull()
    const course = (await publish(payload, 'courses')).id
    expect((await send(s, '/saved-items/save', { course, account: V.id, account_id: V.id, ...FORGED })).status).toBe(200)
    expect(await q('SELECT account_id FROM saved_items WHERE course_id = $1', [course])).toEqual([{ account_id: S.id }])
    await send(await logIn(V.email), '/saved-items/save', { course })
    expect((await send(s, '/saved-items/unsave', { course, account: V.id })).status).toBe(200)
    expect(await q('SELECT account_id FROM saved_items WHERE course_id = $1', [course])).toEqual([{ account_id: V.id }])
    expect((await send(s, '/saved-items/save', { course, scholarship: foreign.scholarships })).status).toBe(400)
  })

  it('opening slots and booking one: the Adviser is the signed-in one, the booking the signed-in student', async () => {
    const day = new Date(Date.now() + 40 * 86_400_000)
    while (day.getUTCDay() !== 1) day.setUTCDate(day.getUTCDate() + 1)
    const date = day.toISOString().slice(0, 10)
    const forged = { adviser: spare, adviser_id: spare, bookedBy: V.id, booked_by_id: V.id, bookedByStaff: spare, booked_by_staff_id: spare, ...FORGED }
    const res = await send(adviserBrowser, '/consultation-slots/open', { date, start: '10:00', end: '10:30', meetLink: newMeet(), ...forged })
    expect(res.status).toBe(200)
    const [slot] = await q(`SELECT * FROM consultation_slots WHERE adviser_id = $1 AND starts_at::date = $2::date`, [adviserBrowser.id, date])
    expect(slot).toMatchObject({ adviser_id: adviserBrowser.id, booked_by_id: null, booked_by_staff_id: null, booked_at: null, cancelled_at: null })
    expect(nowish(slot.created_at)).toBe(true)
    const s = await logIn(S.email)
    await q('UPDATE consultation_slots SET booked_by_id = NULL, booked_at = NULL WHERE booked_by_id = $1', [S.id]) // S holds one already
    expect((await send(s, '/consultation-slots/book', { slot: slot.id, bookedBy: V.id, booked_by_id: V.id, bookedByStaff: spare, ...FORGED })).status).toBe(200)
    expect(await q('SELECT booked_by_id, booked_by_staff_id FROM consultation_slots WHERE id = $1', [slot.id])).toEqual([{ booked_by_id: S.id, booked_by_staff_id: null }])
    const theirs = rows['consultation-slots'].b
    await send(s, '/consultation-slots/cancel', { slot: theirs, student: V.id, bookedBy: V.id })
    expect(await q('SELECT booked_by_id FROM consultation_slots WHERE id = $1', [theirs])).toEqual([{ booked_by_id: V.id }])
  })

  it('a company admin invites: the company is the one they own, the person nobody, the link theirs to the server', async () => {
    const email = newEmail()
    const forged = { account: V.id, account_id: V.id, inviteTokenHash: 'a'.repeat(64), invite_token_hash: 'a'.repeat(64), inviteExpiresAt: '2099-01-01T00:00:00.000Z', invite_expires_at: '2099-01-01T00:00:00.000Z', memberRole: 'company_admin', ...FORGED }
    const res = await send(A.admin, '/company-members/invite', { company: A.company, email, role: 'member', ...forged })
    expect(res.status).toBe(200)
    const [m] = await q('SELECT * FROM company_members WHERE company_id = $1 AND invite_email = $2', [A.company, email])
    expect(m).toMatchObject({ company_id: A.company, account_id: null, member_role: 'member' })
    expect(m.invite_token_hash).not.toBe('a'.repeat(64))
    expect(new Date(m.invite_expires_at as string).getFullYear()).toBeLessThan(2099)
    const role = await send(A.admin, '/company-members/set-role', { member: A.memberRow, role: 'member', company: B.company, account: V.id, memberRole: 'company_admin' })
    expect([200, 400, 409]).toContain(role.status)
    expect(await q('SELECT company_id, account_id, member_role FROM company_members WHERE id = $1', [A.memberRow])).toEqual([{ company_id: A.company, account_id: A.member.id, member_role: 'member' }])
  })

  it('Sales invites a company from a quote: the company comes from the quote and starts with its switches off', async () => {
    const sales = actors.find((a) => a.name === 'sales')!.b
    const quote = await newQuote(payload, { companyName: 'Quote Made Ltd' })
    const forged = { name: 'Forged Name', trusted: true, blocked: true, mainContactAccount: V.id, main_contact_account_id: V.id, emptySince: '2001-01-01T00:00:00.000Z', company: B.company, account: V.id, memberRole: 'member', inviteTokenHash: 'c'.repeat(64), ...FORGED }
    const res = await send(sales, '/company-members/invite-from-quote', { quote: quote.id, ...forged })
    expect(res.status, JSON.stringify(res.json)).toBe(200)
    const company = res.json!.company!
    expect(company).not.toBe(B.company)
    expect(await q('SELECT name, trusted, blocked, main_contact_account_id, empty_since FROM companies WHERE id = $1', [company])).toEqual([{ name: 'Quote Made Ltd', trusted: false, blocked: false, main_contact_account_id: null, empty_since: null }])
    const [m] = await q('SELECT * FROM company_members WHERE company_id = $1', [company])
    expect(m).toMatchObject({ account_id: null, member_role: 'company_admin', invite_email: quote.email })
    expect(m.invite_token_hash).not.toBe('c'.repeat(64))
  })

  it('the public forms: a quote and a sign-up keep what the server sets', async () => {
    const email = newEmail()
    const quote = { companyName: 'Forged Ltd', contactName: 'Sam', email, topic: 'Other', topicOther: 'x', teamSize: 5, status: 'won', actedOn: '2001-01-01T00:00:00.000Z', pillar: '2', company: A.company, companyNote: 'forged note', ...FORGED }
    expect((await api('POST', '/quote-requests/submit', quote)).status).toBe(200)
    const [r] = await q('SELECT * FROM quote_requests WHERE email = $1', [email])
    expect(r).toMatchObject({ status: 'new', acted_on: null, pillar: '4', company_id: null, company_note: null })
    expect(nowish(r.created_at)).toBe(true)
    const who = newEmail()
    const signup = { email: who, pillar: '5', isAdult: true, confirmedAt: '2001-01-01T00:00:00.000Z', unsubscribeTokenHash: 'b'.repeat(64), ...FORGED }
    expect((await api('POST', '/signups/subscribe', signup)).status).toBe(200)
    await settle()
    const [g] = await q('SELECT * FROM signups WHERE email = $1', [who])
    expect(g).toMatchObject({ confirmed_at: null, marketing_consent: false })
    expect(g.unsubscribe_token_hash).not.toBe('b'.repeat(64))
    expect(nowish(g.created_at)).toBe(true)
  })

  it.each(['', '?select[email]=true'])('an Admin adds a colleague%s: the dates, the sessions and the login fields are the server\'s', async (query) => {
    const adminBrowser = actors.find((a) => a.name === 'admin')!.b
    const email = newEmail()
    const forged = {
      sessions: [{ id: crypto.randomUUID(), createdAt: '2001-01-01T00:00:00.000Z', expiresAt: '2099-01-01T00:00:00.000Z' }], deactivatedAt: '2001-01-01T00:00:00.000Z', totpSecret: 'FORGED',
      hash: 'forged', salt: 'forged', loginAttempts: 4, lockUntil: '2099-01-01T00:00:00.000Z', resetPasswordToken: 'forged', resetPasswordExpiration: '2099-01-01T00:00:00.000Z', ...FORGED,
    }
    const res = await send(adminBrowser, `/users${query}`, { name: 'New Colleague', email, password: PASSWORD, role: 'editor', ...forged })
    expect(res.status, JSON.stringify(res.json)).toBe(201)
    const [u] = await q('SELECT * FROM users WHERE email = $1', [email])
    expect(u).toMatchObject({ role: 'editor', deactivated_at: null, totp_secret: null, lock_until: null, reset_password_token: null, reset_password_expiration: null })
    expect(u.id).not.toBe(FORGED.id)
    expect([u.hash, u.salt]).not.toContain('forged')
    expect(Number(u.login_attempts)).toBe(0)
    expect([nowish(u.created_at), nowish(u.updated_at)], `stored ${JSON.stringify([u.created_at, u.updated_at])}`).toEqual([true, true])
    expect(await q('SELECT id FROM users_sessions WHERE _parent_id = $1', [u.id])).toEqual([])
    // A later save still moves the date, though nobody may set it.
    expect((await call(adminBrowser, 'PATCH', `/users/${u.id}`, { name: 'Renamed', updatedAt: '2001-01-01T00:00:00.000Z' })).status).toBe(200)
    const [later] = await q('SELECT updated_at FROM users WHERE id = $1', [u.id])
    expect(new Date(later.updated_at as string).getTime()).toBeGreaterThan(new Date(u.updated_at as string).getTime())
  })

  // The create takes a file the browser put in storage through our link. Everything else in the form is a request to set it.
  describe('a new document', () => {
    const forgery = () => ({ prefix: 'public', _objectKey: 'other-student-folder', _objectkey: 'other-student-folder', url: 'http://beacon.test.invalid/u.pdf', thumbnailURL: 'http://beacon.test.invalid/t.png', width: 5, height: 5, student_id: V.id, ...FORGED })
    // Like `record` in documents.helpers, but not checked against openapi.json: a `?select=` answer is trimmed.
    const record = async (who: Browser | { cookie: string }, link: Link, fields: Record<string, unknown>, file: Record<string, unknown>, query: string) => {
      const form = new FormData()
      form.append('file', JSON.stringify({ filename: link.filename, mimeType: 'application/pdf', size: PDF.length, clientUploadContext: link.clientUploadContext, ...file }))
      form.append('_payload', JSON.stringify(fields))
      const headers = { origin: 'http://localhost:3000', ...('cookie' in who ? { cookie: who.cookie } : {}) }
      const request = new Request(`http://localhost:3000/api/student-documents${query}`, { method: 'POST', headers: 'visit' in who ? who.headers(headers) : headers, body: form })
      const res = 'visit' in who ? await who.visit(() => handleEndpoints({ config, request })) : await handleEndpoints({ config, request })
      return { status: res.status, json: (await res.json().catch(() => null)) as { doc: { id: string } } | null }
    }
    const made = async (who: Browser | { cookie: string }, application: string, extra: Record<string, unknown>, query = '', fileExtra: Record<string, unknown> = {}) => {
      const link = (await askLink(who)).json as Link
      await put(link)
      const res = await record(who, link, { application, docType: 'cv', originalName: 'mine.pdf', student: V.id, ...extra }, fileExtra, query)
      return { res, link }
    }
    const check = async (id: string, link: Link, owner: string) => {
      const [d] = await q('SELECT * FROM student_documents WHERE id = $1', [id])
      expect(d).toMatchObject({ prefix: 'docs', student_id: owner, scan_status: 'pending', filename: link.filename, mime_type: 'application/pdf', thumbnail_u_r_l: null, width: null, height: null, url: `/api/student-documents/file/${link.filename}` })
      expect(d._objectkey, 'the folder the link made, not the one asked for').toBe(keyFor(link).split('/')[1])
      expect(Number(d.filesize)).toBeGreaterThan(0)
      // The upload is logged for the owner, also when `?select=` trims what the hook is given.
      expect(await q(`SELECT student_id, action FROM document_access_log WHERE document_id = $1 AND action = 'upload'`, [id])).toEqual([{ student_id: owner, action: 'upload' }])
      return d
    }

    it.each([['student', 'S', ''], ['student, select leaves most fields out', 'S', '?select[originalName]=true'], ['adviser', 'adviser', ''], ['adviser, select leaves most fields out', 'adviser', '?select[originalName]=true']])('%s: the row and the key are the server\'s', async (_, who, query) => {
      const application = await (await applicant(payload)).start() // not the signed-in student's: the staff may add to any
      const mine = who === 'S' ? await S.start() : application
      const owner = who === 'S' ? S.id : String((await q('SELECT student_id AS id FROM applications WHERE id = $1', [application]))[0].id)
      const { res, link } = await made(who === 'S' ? S : adviserBrowser, mine, forgery(), query, { prefix: 'public', _objectKey: 'other-student-folder' })
      expect(res.status, JSON.stringify(res.json)).toBe(201)
      const d = await check(res.json!.doc.id, link, owner)
      // And the file route still serves this person's own key, never the folder that was asked for.
      scan(keyFor(link))
      await checkScans(payload)
      const opened = await open(who === 'S' ? S : adviserBrowser, d.filename as string)
      expect(opened.status).toBe(302)
      expect(opened.location).toContain(keyFor(link))
      expect(opened.location).not.toContain('other-student-folder')
    })

    // Apart from the cases above, so that a date taken from the request does not hide what they prove.
    it.each([['student', ''], ['student, select leaves most fields out', '?select[originalName]=true'], ['adviser', ''], ['adviser, select leaves most fields out', '?select[originalName]=true']])('%s: createdAt and updatedAt are the server\'s', async (who, query) => {
      const staffMember = who.startsWith('adviser')
      const own = await applicant(payload) // a student has three open applications at most
      const { res } = await made(staffMember ? adviserBrowser : own, await own.start(), forgery(), query)
      expect(res.status, JSON.stringify(res.json)).toBe(201)
      const [d] = await q('SELECT created_at, updated_at FROM student_documents WHERE id = $1', [res.json!.doc.id])
      expect([nowish(d.created_at), nowish(d.updated_at)], `stored ${JSON.stringify(d)}`).toEqual([true, true])
    })

    it('a student cannot attach a file to another student\'s application, and nothing is stored', async () => {
      const before = Number((await q('SELECT count(*) AS id FROM student_documents WHERE student_id = $1', [V.id]))[0].id)
      const { res } = await made(S, rows.applications.b, forgery())
      expect(res.status).toBe(404)
      expect(Number((await q('SELECT count(*) AS id FROM student_documents WHERE student_id = $1', [V.id]))[0].id)).toBe(before)
    })

    it('a company person has no link and no create', async () => {
      for (const who of [A.admin, A.member]) {
        expect((await askLink(who)).status).toBe(403)
        const before = (await snap('student-documents')).count
        expect((await record(who, { url: 'x', filename: `${crypto.randomUUID()}.pdf`, clientUploadContext: {} }, { application: rows.applications.a, docType: 'cv' }, {}, '')).status).toBeGreaterThanOrEqual(400)
        expect((await snap('student-documents')).count).toBe(before)
      }
      expect((await raw(null, 'POST', '/student-documents', new FormData())).status).toBeGreaterThanOrEqual(401)
    })
  })
})

// `me` answers 200 with `user: null` to anyone, so the answer must name the person.
it('the logins are real: every actor is the person they should be, so a refusal above is not a dead cookie', async () => {
  for (const a of actors.filter((x) => x.acc)) expect((await call(a.b, 'GET', '/accounts/me')).json?.user?.id, a.name).toBe(a.acc)
  for (const a of actors.filter((x) => x.user)) expect((await call(a.b, 'GET', '/users/me')).json?.user?.id, a.name).toBe(a.user)
  const half = actors.find((x) => x.name === 'admin without 2-step')!
  expect(await half.b.strategy(), 'password only, no 2-step').toBe('local-jwt')
  expect(await actors.find((x) => x.name === 'admin')!.b.strategy()).toBe('totp')
})
