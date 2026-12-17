import type { Payload } from 'payload'
import type { PoolClient } from 'pg'
import { sql } from '@payloadcms/db-postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SITE_TABLES, tablesUnder } from '../src/db/siteVersion'
import { payloadInstance } from './helpers'
import { makeRow, op } from './facts.helpers'
import { word } from './public.helpers'

// The site's version number is raised by the database, at commit, once per transaction (src/db/siteVersion.ts).
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const version = async () => Number((await q('SELECT n FROM site_version WHERE id = 1'))[0]?.n ?? 0)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const link = (client: { query: PoolClient['query'] } = payload.db.pool) =>
  client.query('INSERT INTO short_links (slug, target_url, kind) VALUES ($1, $2, $3) RETURNING id', [`sv-${word()}`, 'https://x.test.invalid', 'essentials']).then((r) => r.rows[0].id as string)
const touch = (id: string, client: { query: PoolClient['query'] } = payload.db.pool) => client.query('UPDATE short_links SET url_tag = $1 WHERE id = $2', [word(), id])
const clientOf = () => payload.db.pool.connect()

// How many times the number was written by the transaction so far. SET CONSTRAINTS ALL IMMEDIATE fires the deferred
// triggers at that point (all of them, for every row so far), and pg_stat_xact_user_tables counts this transaction's own
// writes, but the count carries over from earlier transactions of the same connection, so it is read before and after.
// Comparing the numbers before and after cannot tell one raise from two in the same millisecond; this can.
const WRITES = `SELECT coalesce(sum(n_tup_ins + n_tup_upd), 0)::int AS c FROM pg_stat_xact_user_tables WHERE relname = 'site_version'`
const raises = async (work: (c: PoolClient) => Promise<unknown>) => {
  const c = await clientOf()
  try {
    await c.query('BEGIN')
    const start = (await c.query(WRITES)).rows[0].c as number
    await work(c)
    await c.query('SET CONSTRAINTS ALL IMMEDIATE')
    return ((await c.query(WRITES)).rows[0].c as number) - start
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
}

describe('what raises the number', () => {
  it('a plain statement outside Payload raises it once: insert, update, delete', async () => {
    let before = await version()
    const id = await link()
    expect(await version()).toBeGreaterThan(before)
    before = await version()
    await touch(id)
    expect(await version()).toBeGreaterThan(before)
    before = await version()
    await q('DELETE FROM short_links WHERE id = $1', [id])
    expect(await version()).toBeGreaterThan(before)
    const [one, two] = [await link(), await link()]
    expect(await raises((c) => touch(one, c))).toBe(1)
    expect(await raises((c) => c.query('DELETE FROM short_links WHERE id = $1', [two]))).toBe(1)
    expect(await raises((c) => link(c))).toBe(1)
  })

  it('a transaction with many changes to many tables raises it once, at commit, not before', async () => {
    const ids = [await link(), await link()]
    const many = async (c: PoolClient) => {
      for (const id of ids) await touch(id, c)
      await c.query(`UPDATE site_settings SET company_name = company_name`)
      await link(c)
    }
    expect(await raises(many)).toBe(1)
    const before = await version()
    const c = await clientOf()
    try {
      await c.query('BEGIN')
      await many(c)
      expect(await version(), 'nothing is raised while the transaction runs').toBe(before)
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    expect(await version()).toBeGreaterThan(before)
  })

  it('a rollback raises nothing, and neither does a rollback to a savepoint', async () => {
    const id = await link()
    const before = await version()
    const c = await clientOf()
    try {
      await c.query('BEGIN')
      await touch(id, c)
      await c.query('ROLLBACK')
      await c.query('BEGIN')
      await c.query('SAVEPOINT s')
      await touch(id, c)
      await c.query('ROLLBACK TO s')
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    expect(await version()).toBe(before)
    // a change kept before the savepoint still counts
    const d = await clientOf()
    try {
      await d.query('BEGIN')
      await touch(id, d)
      await d.query('SAVEPOINT s')
      await touch(id, d)
      await d.query('ROLLBACK TO s')
      await d.query('COMMIT')
    } finally {
      d.release()
    }
    expect(await version()).toBeGreaterThan(before)
    expect(await raises(async (c) => {
      await touch(id, c)
      await c.query('SAVEPOINT s')
      await touch(id, c)
      await c.query('ROLLBACK TO s')
    })).toBe(1)
    expect(await raises(async (c) => {
      await c.query('SAVEPOINT s')
      await touch(id, c)
      await c.query('ROLLBACK TO s')
    })).toBe(0)
  })

  it('one Payload save raises it once, however many tables and child rows it writes', async () => {
    const row = { ...(await makeRow(payload, 'courses')), _status: 'published' }
    const transactionID = await payload.db.beginTransaction()
    try {
      const db = (payload.db as unknown as { sessions: Record<string, { db: { execute: (q: unknown) => Promise<{ rows: { c: number }[] }> } }> }).sessions[transactionID as string].db
      const start = (await db.execute(sql.raw(WRITES))).rows[0].c
      await op(payload, 'create', 'courses', row, { req: { transactionID } } as never)
      await db.execute(sql`SET CONSTRAINTS ALL IMMEDIATE`)
      expect((await db.execute(sql.raw(WRITES))).rows[0].c - start).toBe(1)
    } finally {
      await payload.db.rollbackTransaction(transactionID as never)
    }
  })

  it('changes the public does not see raise nothing: a draft version and a user', async () => {
    const course = await op(payload, 'create', 'courses', { ...(await makeRow(payload, 'courses')), _status: 'published' })
    const before = await version()
    await q(`UPDATE _courses_v SET version_title = 'x' WHERE parent_id = $1`, [course.id])
    await q(`UPDATE users SET updated_at = updated_at`)
    expect(await version()).toBe(before)
  })
})

describe('the number is never reused', () => {
  it('a deleted row starts again above every earlier number', async () => {
    await link()
    const before = await version()
    await q('DELETE FROM site_version')
    expect(await version()).toBe(0)
    await link()
    expect(await version()).toBeGreaterThan(before)
    expect(await version()).toBeGreaterThan(Date.now() - 60_000) // it is the time in milliseconds
  })

  it('raises in the same millisecond still give different numbers', async () => {
    const id = await link()
    await q(`UPDATE site_version SET n = (extract(epoch FROM clock_timestamp()) * 1000)::bigint + 60000`) // the clock is behind the number
    const ahead = await version()
    await touch(id)
    expect(await version()).toBe(ahead + 1)
    await touch(id)
    expect(await version()).toBe(ahead + 2)
    const seen = [] as number[]
    for (let i = 0; i < 40; i++) {
      await touch(id)
      seen.push(await version())
    }
    expect(seen.every((n, i) => i === 0 || n > seen[i - 1])).toBe(true)
    await q(`UPDATE site_version SET n = (extract(epoch FROM clock_timestamp()) * 1000)::bigint`) // the clock catches up again, as it would
  })
})

describe('what a long transaction blocks', () => {
  it('nothing: an unrelated save does not wait for a transaction that stays open', async () => {
    const [a, b] = [await link(), await link()]
    const long = await clientOf()
    try {
      await long.query('BEGIN')
      await touch(a, long)
      const started = Date.now()
      await touch(b) // another connection, committed at once
      expect(Date.now() - started).toBeLessThan(1500)
      await long.query('COMMIT')
    } finally {
      long.release()
    }
  })

  it('no deadlock: a script saves two rows in one transaction while an editor saves the second', async () => {
    const [one, two] = [await link(), await link()]
    const script = await clientOf()
    const editor = await clientOf()
    try {
      await script.query('BEGIN')
      await touch(one, script)
      await editor.query('BEGIN')
      await touch(two, editor) // the editor holds row two
      const second = touch(two, script) // the script now waits for row two
      await wait(300)
      await editor.query('COMMIT') // the editor is done; the script goes on
      await second
      await script.query('COMMIT')
    } finally {
      script.release()
      editor.release()
    }
  })
})

describe('a bulk change', () => {
  it('of 5,000 rows raises it once, and stays in budget', async () => {
    const tag = word()
    const c = await clientOf()
    try {
      await c.query('BEGIN')
      await c.query(`INSERT INTO short_links (slug, target_url, kind, url_tag) SELECT 'bulk-${tag}-' || g, 'https://x.test.invalid', 'essentials', 'a' FROM generate_series(1, 5000) g`)
      await c.query('COMMIT')
      const before = await version()
      const started = Date.now()
      await c.query('BEGIN')
      const start = (await c.query(WRITES)).rows[0].c
      await c.query(`UPDATE short_links SET url_tag = 'b' WHERE slug LIKE 'bulk-${tag}-%'`)
      await c.query('SET CONSTRAINTS ALL IMMEDIATE') // fires the 5,000 deferred events now, so the writes can be counted
      const writes = (await c.query(WRITES)).rows[0].c - start
      await c.query('COMMIT')
      const took = Date.now() - started
      expect(writes).toBe(1)
      expect(await version()).toBeGreaterThan(before)
      expect(took, `5,000 updated rows took ${took} ms`).toBeLessThan(1500)
      await c.query(`DELETE FROM short_links WHERE slug LIKE 'bulk-${tag}-%'`)
    } finally {
      c.release()
    }
  })
})

describe('which tables have the trigger', () => {
  it('every table the public pages read, and every table below them, has it', async () => {
    const wanted = (await q(tablesUnder(SITE_TABLES))).map((r) => r.t as string)
    expect(wanted).toEqual(expect.arrayContaining(SITE_TABLES))
    const have = (await q(`SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname LIKE 'site_version\\_%' AND NOT tgisinternal`)).map((r) => r.t as string)
    for (const t of wanted) expect(have, `${t} is read by the public pages (or sits under a table that is) and has no site_version trigger`).toContain(t)
    expect(have.sort()).toEqual(wanted.sort())
  })

  // Written out, so that a fault in the query above (which the migration also uses) cannot hide here.
  it('the tables are these, child tables included', async () => {
    const have = (await q(`SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname LIKE 'site_version\\_%' AND NOT tgisinternal`)).map((r) => r.t as string)
    expect(have.sort()).toEqual(
      ['campuses', 'cost_figures', 'courses', 'essentials', 'guide_pages', 'media', 'offerings', 'pages', 'partners', 'scholarships', 'short_links', 'site_settings', 'site_settings_application_statuses', 'site_settings_pillars', 'site_settings_training_topics', 'visa_steps'],
    )
  })

  it('every public collection is one of those tables, and every collection the public loaders read is a public collection', async () => {
    const { readFileSync } = await import('node:fs')
    const table = (slug: string) => slug.replaceAll('-', '_')
    const read = [...readFileSync('src/site/data.ts', 'utf8').matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).filter((n) => n in payload.collections)
    const search = [...readFileSync('src/site/search.ts', 'utf8').matchAll(/'([a-z-]+)'/g)].map((m) => m[1]).filter((n) => n in payload.collections)
    const names = new Set([...read, ...search])
    expect(names.size).toBeGreaterThan(8)
    for (const name of names) expect(SITE_TABLES, `${name} is read by a public page but is not in SITE_TABLES`).toContain(table(name))
    // users, accounts and the like are never read by the public loaders
    expect([...names].filter((n) => ['users', 'accounts', 'leads'].includes(n))).toEqual([])
  })

  it('a table that is not public has none: a user and a draft version', async () => {
    const have = (await q(`SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname LIKE 'site_version\\_%'`)).map((r) => r.t as string)
    expect(have).not.toContain('users')
    expect(have.filter((t) => t.startsWith('_') || t.startsWith('"_'))).toEqual([])
  })
})
