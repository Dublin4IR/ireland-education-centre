import type { Payload } from 'payload'
import { api, waiting } from './accounts.helpers'

// For saves that need a second database connection while they hold the first. With every connection but one taken, such a
// save hangs every time; with all ten free it hangs only when enough people save at the same moment.

type Call = () => Promise<{ status: number }>
const open = (payload: Payload) => payload.db.pool.connect()
type Client = Awaited<ReturnType<typeof open>>

// Far below the time after which the pool gives up on a waiting request (about 25 seconds): a save that got through only because its
// second connection was refused still counts as hanging.
const LIMIT = 4_500
const HANGS = 'hangs'

export const within = <T>(work: Promise<T>, ms = LIMIT) => {
  let timer: NodeJS.Timeout
  return Promise.race([work, new Promise<typeof HANGS>((done) => (timer = setTimeout(() => done(HANGS), ms)))]).finally(() => clearTimeout(timer))
}

export const hold = async (payload: Payload, count: number) => {
  const held: Client[] = []
  for (let i = 0; i < count; i++) held.push(await open(payload))
  return held
}

// Sends all calls at once, then runs what Next's `after` would run, all at once too, then reads as a visitor. `free` is how many
// connections are left. Whatever happened, every call has ended and the pool is empty when this returns.
export const atOnce = async (payload: Payload, calls: Call[], free?: number) => {
  const { pool } = payload.db
  const { max } = pool.options
  const used = new Set<Client>()
  const quiet = (client: Client) => {
    if (!used.has(client)) client.on('error', () => undefined) // an ended session must not end the test run
    used.add(client)
  }
  pool.on('acquire', quiet)
  const held = await hold(payload, max - (free ?? max))
  const answers: Record<string, number> = {}
  let ended = false
  const work = Promise.all(
    calls.map(async (call) => {
      const answer = await call().then((r) => String(r.status), (e: Error) => e.message)
      answers[answer] = (answers[answer] ?? 0) + 1
    }),
  )
    .then(() => Promise.all(waiting.splice(0).map((later) => later())))
    .then(() => 'finishes' as const)
    .finally(() => (ended = true))
  try {
    const outcome = await within(work)
    const visitor = await within(api('GET', '/courses?limit=1').then((r) => r.status), 3_000)
    return { outcome, answers: { ...answers }, visitor } // a copy: clearing up adds to it
  } finally {
    // Room for a second connection for each stuck call, so they end by themselves. A finished query lets the next one in.
    pool.options.max = max + 2 * calls.length
    for (const client of held) client.release()
    for (const until = Date.now() + 3_000; !ended && Date.now() < until; ) await within(pool.query('SELECT 1'), 20)
    if (!ended) {
      // Stuck on something else, such as a row lock: end the sessions of this database that are inside a transaction.
      await within(pool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid() AND xact_start IS NOT NULL`), 2_000)
      await within(work.catch(() => undefined), 2_000)
    }
    waiting.length = 0
    for (const client of await hold(payload, pool.idleCount)) client.release(true)
    pool.options.max = max
    pool.off('acquire', quiet)
  }
}

// Every statement sent to the database while `run` runs, on any connection.
export const statements = async (payload: Payload, run: () => Promise<unknown>) => {
  const { prototype } = (payload.db.pool as unknown as { Client: { prototype: { query: (...args: unknown[]) => unknown } } }).Client
  const real = prototype.query
  let count = 0
  prototype.query = function (...args) {
    count++
    return real.apply(this, args)
  }
  try {
    await run()
  } finally {
    prototype.query = real
  }
  return count
}
