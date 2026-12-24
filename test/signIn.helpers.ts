import config from '@payload-config'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import { handleEndpoints, type Payload } from 'payload'
import { newAccount, PASSWORD } from './accounts.helpers'
import { newStaff } from './helpers'
import { Browser } from './http'
import { checkAnswer } from './openapi'

// For the sign-in tests: requests with exactly the headers given, and a list of every password that is hashed. A test file
// using this starts with: vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

export type Slug = 'accounts' | 'users'
export const SLUGS: Slug[] = ['accounts', 'users']
export const WRONG = 'wrong-password-123'
export const OWN = 'http://localhost:3000'
export const anyAddress = () => new Browser().address

// Every password hash the app asks for, in order. `during` lets a test do something while one of them is being made.
type Hash = { password: string; salt: string; rounds: number }
export const hashes: Hash[] = []
let onHash: ((hash: Hash) => Promise<unknown> | void) | undefined
export const watchHash = (run: typeof onHash) => void (onHash = run)
type Pbkdf2 = typeof crypto.pbkdf2
const light = crypto.pbkdf2 // as test/setup.ts left it
crypto.pbkdf2 = ((...args: Parameters<Pbkdf2>) => {
  const hash = { password: String(args[0]), salt: String(args[1]), rounds: args[2] }
  hashes.push(hash)
  const wait = onHash?.(hash)
  if (wait) void wait.finally(() => light(...args))
  else light(...args)
}) as Pbkdf2
syncBuiltinESMExports()

export const person = async (payload: Payload, slug: Slug) => {
  const { id, email } = slug === 'users' ? await newStaff(payload, 'editor') : await newAccount(payload)
  const { rows } = await payload.db.pool.query(`SELECT salt FROM ${slug} WHERE id = $1`, [id])
  return { slug, id: String(id), email, salt: rows[0].salt as string }
}
export type Person = Awaited<ReturnType<typeof person>>

// Wrong passwords that were really compared with the stored one of this person.
export const compared = ({ salt }: { salt: string }) => hashes.filter((h) => h.salt === salt && h.password !== PASSWORD).length

// Runs `work` to the end while the password of this person is being checked. Returns whether that check ever came.
export const during = (salt: string, work: () => Promise<unknown>) => {
  const state = { ran: false }
  watchHash((hash) => {
    if (state.ran || hash.salt !== salt) return
    state.ran = true
    return work()
  })
  return state
}

type Options = { ip?: string; headers?: Record<string, string | null>; browser?: Browser; documented?: boolean }
// `body`: an object goes as JSON, anything else as it is. A header that is null is left out.
export const post = async (path: string, body: object | BodyInit, { ip = anyAddress(), headers = {}, browser = new Browser(), documented = true }: Options = {}) => {
  const plain = typeof body === 'string' || body instanceof FormData || body instanceof URLSearchParams || body instanceof Uint8Array
  const all = { origin: OWN, 'x-vercel-forwarded-for': ip, ...(plain ? {} : { 'content-type': 'application/json' }), ...headers }
  const cookie = [...browser.jar].map(([k, v]) => `${k}=${v}`).join('; ')
  const request = new Request(`http://localhost:3000/api${path}`, {
    method: 'POST',
    headers: Object.entries({ ...(cookie ? { cookie } : {}), ...all }).filter((h): h is [string, string] => h[1] !== null),
    body: plain ? (body as BodyInit) : JSON.stringify(body),
  })
  const res = await browser.visit(() => handleEndpoints({ config, request }))
  const text = await res.text()
  const json = JSON.parse(text)
  if (documented) checkAnswer('POST', path, res.status, json)
  return { status: res.status, text, json, cookies: res.headers.getSetCookie(), retryAfter: res.headers.get('retry-after') }
}

export const signIn = ({ slug, email }: { slug: Slug; email: string }, password: unknown = PASSWORD, options?: Options) => post(`/${slug}/login`, { email, password }, options)
// `n` wrong passwords at the same moment, each from an address of its own unless one is given.
export const wrong = (who: { slug: Slug; email: string }, n: number, options?: Options) => Promise.all(Array.from({ length: n }, () => signIn(who, WRONG, options)))
export const statuses = (answers: { status: number }[]) => {
  const count: Record<string, number> = {}
  for (const { status } of answers) count[status] = (count[status] ?? 0) + 1
  return count
}
