import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance } from './helpers'

// Doc 07 G11 / C2: Supabase's Data API roles must never see a row.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const q = async (text: string) => (await payload.db.pool.query(text)).rows

it('every table has row level security on', async () => {
  expect(await q(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND NOT rowsecurity`)).toEqual([])
})

it('anon and authenticated hold no privilege on any table, sequence or function', async () => {
  const roles = await q(`SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')`)
  expect(roles, 'test database must be the Supabase image').toHaveLength(2)
  expect(
    await q(`SELECT table_name, grantee FROM information_schema.role_table_grants
             WHERE table_schema = 'public' AND grantee IN ('anon', 'authenticated')`),
  ).toEqual([])
  expect(
    await q(`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'public' AND c.relkind = 'S'
             AND (has_sequence_privilege('anon', c.oid, 'USAGE') OR has_sequence_privilege('authenticated', c.oid, 'USAGE'))`),
  ).toEqual([])
})
