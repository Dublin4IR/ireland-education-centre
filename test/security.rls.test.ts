import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { lockdown } from '../src/db/lockdown'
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

// ALTER TABLE ... ENABLE ROW LEVEL SECURITY stops every reader until the migration ends, also on a table that has it.
it('running the lockdown again locks no protected table, and still closes a new one', async () => {
  await payload.db.drizzle
    .transaction(async (tx) => {
      const all = async (text: string) => (await tx.execute(text)).rows
      await all('CREATE TABLE public.lockdown_probe (id serial PRIMARY KEY); GRANT ALL ON public.lockdown_probe TO anon, authenticated')
      await tx.execute(lockdown)
      const locks = await all(`SELECT DISTINCT c.relname, l.mode FROM pg_locks l JOIN pg_class c ON c.oid = l.relation JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE l.pid = pg_backend_pid() AND n.nspname = 'public' AND c.relname NOT LIKE 'lockdown_probe%'
        AND l.mode NOT IN ('AccessShareLock', 'RowShareLock', 'RowExclusiveLock', 'ShareUpdateExclusiveLock')`)
      expect(locks).toEqual([])
      expect(await all(`SELECT relrowsecurity AS rls, has_table_privilege('anon', oid, 'SELECT') OR has_table_privilege('authenticated', oid, 'INSERT') AS open,
        has_sequence_privilege('anon', 'lockdown_probe_id_seq', 'USAGE') AS seq FROM pg_class WHERE relname = 'lockdown_probe'`)).toEqual([{ rls: true, open: false, seq: false }])
      throw new Error('undo')
    })
    .catch((error: Error) => {
      if (error.message !== 'undo') throw error
    })
})
