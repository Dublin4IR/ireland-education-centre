import type { Payload } from 'payload'
import { vi } from 'vitest'
import * as route from '../src/app/(payload)/api/[...slug]/route'
import { applicant, staffBrowser } from './applications.helpers'
import { newStaff } from './helpers'
import { Browser } from './http'
import { slugOf } from './images.helpers'

// Requests through the handlers Next itself calls for /api/*, so a rule counts wherever it is built: in that file, in a hook or
// in an access rule. A file using this fakes next/headers (test/http.ts).
type Method = 'GET' | 'HEAD' | 'POST' | 'PATCH' | 'DELETE'
export type Who = Browser | null // null: a visitor
export const call = async (who: Who, method: Method, path: string, body?: BodyInit, more: Record<string, string> = {}) => {
  const browser = who ?? new Browser()
  const handler = route[method === 'HEAD' ? 'GET' : method] // Next answers HEAD with the GET handler
  const request = new Request(`http://localhost:3000/api${path}`, { method, headers: browser.headers(more), body })
  const res = await browser.visit(() => handler(request, slugOf(request)))
  const bytes = Buffer.from(await res.arrayBuffer())
  const json = res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(bytes.toString()) : null
  return { status: res.status, headers: res.headers, bytes, text: bytes.toString('latin1'), json }
}

// A student or company person, signed in.
export const accountBrowser = async (payload: Payload, kind: 'student' | 'company' = 'student') => {
  const person = await applicant(payload, { kind })
  const browser = new Browser()
  const [name, value] = person.cookie.split('=')
  browser.jar.set(name, value)
  return Object.assign(browser, { person })
}
// A staff member who gave the password and not the 2-step code.
export const halfway = async (payload: Payload, role: Parameters<typeof newStaff>[1]) => {
  const browser = await staffBrowser(payload, role)
  browser.jar.clear()
  const { status } = await browser.login(browser.email)
  if (status !== 200 || (await browser.strategy()) === 'totp') throw new Error('not signed in by password only')
  return browser
}

type Query = { text: string; values?: unknown[] }
type Plan = { 'Node Type': string; 'Relation Name'?: string; 'Shared Hit Blocks': number; 'Shared Read Blocks': number; Plans?: Plan[] }
// Every statement that any connection sends while `run` works.
export const watch = async <T>(payload: Payload, run: () => Promise<T>) => {
  const c = await payload.db.pool.connect()
  let proto = Object.getPrototypeOf(c)
  while (!Object.hasOwn(proto, 'query')) proto = Object.getPrototypeOf(proto)
  c.release()
  const queries: Query[] = []
  const real = proto.query as (...a: unknown[]) => unknown
  const spy = vi.spyOn(proto, 'query').mockImplementation(function (this: unknown, ...args: unknown[]) {
    const [q, values] = args as [Query | string, unknown[] | undefined]
    queries.push({ text: typeof q === 'string' ? q : q.text, values: Array.isArray(values) ? values : (q as Query).values })
    return Reflect.apply(real, this, args)
  })
  try {
    return { result: await run(), queries }
  } finally {
    spy.mockRestore()
  }
}
const scans = (p: Plan): string[] => [...(p['Node Type'] === 'Seq Scan' ? [p['Relation Name'] ?? ''] : []), ...(p.Plans ?? []).flatMap(scans)]
// The reads among them, each again with EXPLAIN: 8 kB pages, and the tables read whole.
export const cost = async (payload: Payload, queries: Query[]) => {
  const reads = queries.filter((q) => /^\s*(select|with)/i.test(q.text))
  const plans: Plan[] = []
  for (const { text, values } of reads) plans.push((await payload.db.pool.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`, values)).rows[0]['QUERY PLAN'][0].Plan)
  return { queries: reads.map((q) => q.text.slice(0, 160)), pages: plans.reduce((t, p) => t + p['Shared Hit Blocks'] + p['Shared Read Blocks'], 0), scans: plans.flatMap(scans) }
}

// `count` more rows like the row `id`, by plain SQL: thousands through Payload would take minutes. `set` gives a column another value,
// as SQL, where `n` is the number of the copy.
export const copies = async (payload: Payload, table: string, id: string, count: number, set: Record<string, string>) => {
  const { rows } = await payload.db.pool.query(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_generated = 'NEVER' AND column_name <> 'id'`, [table])
  const names = rows.map((r) => r.c as string)
  const made = await payload.db.pool.query(
    `INSERT INTO ${table} (${names.map((n) => `"${n}"`)}) SELECT ${names.map((n) => (n in set ? set[n] : `t."${n}"`))} FROM ${table} t, generate_series(1, ${count}) n WHERE t.id = $1 RETURNING id`,
    [id],
  )
  return made.rows.map((r) => r.id as string)
}
