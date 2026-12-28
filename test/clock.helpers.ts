import type { Payload } from 'payload'
import { vi } from 'vitest'
import { hold } from './connections.helpers'

// One clock that stands still, for our code (`Date`) and for Postgres (`now()` and its two sisters, not CURRENT_TIMESTAMP).
// Postgres looks for a function in the first schema of its search path, so new connections get one with these in front.
const NAMES = ['now', 'clock_timestamp', 'statement_timestamp']

const newConnections = async (payload: Payload, options?: string) => {
  const { pool } = payload.db
  ;(pool.options as { options?: string }).options = options
  for (const client of await hold(payload, pool.idleCount)) client.release(true)
}

export const setClock = async (payload: Payload, at: Date) => {
  const { pool } = payload.db
  if (!vi.isFakeTimers()) {
    await pool.query(`
      DROP SCHEMA IF EXISTS test_clock CASCADE;
      CREATE SCHEMA test_clock;
      CREATE TABLE test_clock.at (now timestamptz);
      INSERT INTO test_clock.at VALUES (now());
      ${NAMES.map((name) => `CREATE FUNCTION test_clock.${name}() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT now FROM test_clock.at';`).join('\n')}`)
    vi.useFakeTimers({ toFake: ['Date'] })
    await newConnections(payload, '-c search_path=test_clock,pg_catalog,public,extensions')
  }
  vi.setSystemTime(at)
  await pool.query('UPDATE test_clock.at SET now = $1', [at])
  const { rows } = await pool.query('SELECT now() AS at')
  if (rows[0].at.getTime() !== at.getTime() || Date.now() !== at.getTime()) throw new Error('the clocks do not agree')
}

export const realClock = async (payload: Payload) => {
  if (!vi.isFakeTimers()) return
  vi.useRealTimers()
  await newConnections(payload)
  await payload.db.pool.query('DROP SCHEMA test_clock CASCADE')
}
