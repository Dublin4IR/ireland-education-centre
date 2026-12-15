import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { newAccount } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'

// What src/db/staleWrites.ts adds to a login, refresh or logout: one row lock and one read of the same row.
// Budgets in 8 kB pages, with 5,000 people and 10,000 sessions in the tables. Measured: lock 4, read 6.
const BUDGET = { statements: 2, lock: 8, read: 12 }

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

type Query = { text: string; values?: unknown[] }

it.each(['users', 'accounts'] as const)('%s: the lock and the second read stay within their budgets', async (slug) => {
  const person = slug === 'users' ? await newStaff(payload, 'editor') : await newAccount(payload)
  const req = await createLocalReq({}, payload)
  const row = (await payload.db.findOne<Record<string, unknown> & { id: string }>({ collection: slug, where: { id: { equals: person.id } }, req }))!

  // Every statement sent during one sign-in's write, as it goes over the wire.
  const c = await payload.db.pool.connect()
  const client = Object.getPrototypeOf(c) as { query: (...a: unknown[]) => unknown }
  const real = client.query
  const sent: Query[] = []
  client.query = function (...a: unknown[]) {
    const text = typeof a[0] === 'string' ? a[0] : (a[0] as Query).text
    sent.push({ text, values: (a[1] as unknown[] | undefined) ?? (a[0] as Query).values })
    return real.apply(this, a)
  }
  try {
    const session = { id: crypto.randomUUID(), createdAt: new Date(), expiresAt: new Date(Date.now() + 60_000) }
    await payload.db.updateOne({ collection: slug, id: person.id, data: { ...row, sessions: [session], updatedAt: null }, req, returning: false })
  } finally {
    client.query = real
  }

  try {
    const selects = sent.filter((s) => /^select/i.test(s.text))
    expect(selects, JSON.stringify(sent.map((s) => s.text))).toHaveLength(BUDGET.statements)
    await c.query('BEGIN')
    await c.query(
      slug === 'users'
        ? `INSERT INTO users (name, role, email) SELECT 'p', 'editor', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5000) g`
        : `INSERT INTO accounts (kind, name, email) SELECT 'student', 'p', 'perf-' || g || '@test.invalid' FROM generate_series(1, 5000) g`,
    )
    await c.query(`INSERT INTO ${slug}_sessions (_order, _parent_id, id, created_at, expires_at)
                   SELECT n, p.id, gen_random_uuid(), now(), now() FROM ${slug} p, generate_series(1, 2) n WHERE p.email LIKE 'perf-%'`)
    await c.query(`ANALYZE ${slug}`)
    await c.query(`ANALYZE ${slug}_sessions`)
    const pages = []
    for (const { text, values } of selects) {
      const { rows } = await c.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)
      const plan = rows[0]['QUERY PLAN'][0].Plan
      pages.push(plan['Shared Hit Blocks'] + plan['Shared Read Blocks'])
    }
    expect(pages[0], `lock: ${pages}`).toBeLessThanOrEqual(BUDGET.lock)
    expect(pages[1], `read: ${pages}`).toBeLessThanOrEqual(BUDGET.read)
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
})
