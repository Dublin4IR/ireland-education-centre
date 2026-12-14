import type { CollectionSlug, Payload, PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance, staff } from './helpers'

// G14 frame (doc 07): every collection and every operation is tried as every role,
// and the result must match this table. A new collection fails here until it is added.
// all = every row, own = only their own row, none = refused.
type Result = 'all' | 'own' | 'none'
const ROLES = ['anonymous', 'admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
type Role = (typeof ROLES)[number]
type Row = Partial<Record<Role, Result>> & { default: Result }

const EXPECTED: Record<string, Record<string, Row>> = {
  users: {
    create: { default: 'none', admin: 'all' },
    read: { default: 'own', anonymous: 'none', admin: 'all' },
    update: { default: 'own', anonymous: 'none', admin: 'all' },
    delete: { default: 'none' },
    unlock: { default: 'none', admin: 'all' },
  },
}
// Payload's and the 2-step add-on's own collections, listed so a change to their rules shows up here.
const STAFF: Row = { default: 'all', anonymous: 'none' }
const OWN: Row = { default: 'own', anonymous: 'none' }
const NONE: Row = { default: 'none' }
EXPECTED['totp-attempts'] = { create: NONE, read: NONE, update: NONE, delete: NONE }
EXPECTED['payload-kv'] = { create: NONE, read: NONE, update: NONE, delete: NONE }
EXPECTED['payload-migrations'] = { create: NONE, read: NONE, update: NONE, delete: NONE } // locked in payload.config.ts
EXPECTED['payload-preferences'] = { create: STAFF, read: OWN, update: OWN, delete: OWN }
EXPECTED['payload-locked-documents'] = { create: STAFF, read: STAFF, update: STAFF, delete: STAFF, readVersions: STAFF }

const asResult = (r: unknown): Result => (r === true ? 'all' : r ? 'own' : 'none')

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const userFor = (role: Role, verified: boolean) => (role === 'anonymous' ? null : staff(crypto.randomUUID(), role, verified))

const check = async (slug: string, table: Record<string, Row>, verified: boolean) => {
  const access = payload.collections[slug as CollectionSlug].config.access as Record<string, (a: unknown) => unknown>
  for (const [op, row] of Object.entries(table)) {
    expect(typeof access[op], `${slug}.${op} has no rule`).toBe('function')
    for (const role of ROLES) {
      const req = { user: userFor(role, verified), payload } as unknown as PayloadRequest
      const got = asResult(await access[op]({ req }))
      const want = verified ? (row[role] ?? row.default) : 'none'
      // Unverified staff (no 2-step this session) get only their own users row (for `me` during setup)
      // and, from Payload, their own preferences and reading edit locks: the admin screens need them.
      const UNVERIFIED_OPEN: Record<string, Result> = {
        'users.read': 'own',
        'payload-preferences.create': 'all',
        'payload-preferences.read': 'own',
        'payload-preferences.update': 'own',
        'payload-preferences.delete': 'own',
        'payload-locked-documents.read': 'all',
      }
      const wantUnverified = role === 'anonymous' ? 'none' : (UNVERIFIED_OPEN[`${slug}.${op}`] ?? 'none')
      expect(got, `${slug}.${op} as ${role}${verified ? '' : ' (no 2-step)'}`).toBe(verified ? want : wantUnverified)
    }
  }
}

it('every collection is in the expected table', () => {
  expect(Object.keys(payload.collections).sort()).toEqual(Object.keys(EXPECTED).sort())
})

it('every role gets exactly its expected access, with 2-step passed', async () => {
  for (const [slug, table] of Object.entries(EXPECTED)) await check(slug, table, true)
})

it('staff who have not passed 2-step are refused everywhere except reading their own row (forceSetup, D-130)', async () => {
  for (const [slug, table] of Object.entries(EXPECTED)) await check(slug, table, false)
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
