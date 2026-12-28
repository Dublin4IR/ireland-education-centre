import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHmac } from 'node:crypto'
import { handleEndpoints } from 'payload'
import { checkAnswer } from './openapi'

// A browser with its own cookies, talking to the real REST handler without a server.
// payload-totp reads and writes cookies through next/headers, which only works inside Next, so a test file using this
// starts with: vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
const current = new AsyncLocalStorage<Browser>()
export const nextHeaders = {
  cookies: async () => {
    const jar = current.getStore()?.jar
    if (!jar) throw new Error('cookies() outside a Browser request')
    return {
      get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
      set: (name: string, value: string) => void jar.set(name, value),
      delete: (name: string) => void jar.delete(name),
    }
  },
  // For pages, which read the request through next/headers too.
  headers: async () => {
    const here = current.getStore()
    if (!here) throw new Error('headers() outside a Browser request')
    return here.headers()
  },
}

export const PASSWORD = 'not-a-real-password-1' // the one newStaff sets
const KEY = '12345678901234567890'
export const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ' // KEY in base32, the example from RFC 6238
const STEP = 30_000
// The code of now, or of so many half minutes later (1) or earlier (-1). payload-totp takes one on each side.
export const code = (away = 0) => {
  const step = Buffer.alloc(8)
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / STEP) + away))
  const mac = createHmac('sha1', KEY).update(step).digest()
  const at = mac[19] & 15
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0')
}

// The half minute of the last code each person set up 2-step with. A code works once.
const setUpWith = new Map<string, number>()

export class Browser {
  jar = new Map<string, string>()
  address = `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join('.')}`

  headers(more: Record<string, string> = {}) {
    return new Headers({ origin: 'http://localhost:3000', cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '), ...more })
  }

  // Runs server code, such as a page, as a request of this browser.
  visit<T>(run: () => T): T {
    return current.run(this, run)
  }

  async fetch(method: string, path: string, body?: string, more: Record<string, string> = {}) {
    // The address only counts when a test sets VERCEL (src/db/formRate.ts).
    const headers = this.headers({ 'content-type': 'application/json', 'x-vercel-forwarded-for': this.address, ...more })
    const request = new Request(`http://localhost/api${path}`, { method, headers, body })
    const res = await this.visit(() => handleEndpoints({ config, request }))
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair.indexOf('=')
      this.jar.set(pair.slice(0, at), pair.slice(at + 1))
    }
    const type = res.headers.get('content-type')?.split(';')[0]
    const json = type === 'application/pdf' ? null : await res.clone().json().catch(() => null)
    checkAnswer(method, path, res.status, json, type)
    return res
  }

  async send(method: string, path: string, body?: unknown) {
    const res = await this.fetch(method, path, body === undefined ? undefined : JSON.stringify(body))
    return { status: res.status, body: await res.json().catch(() => null) }
  }

  // The app has no GraphQL route; this proves the rules would hold if one were added.
  async graphql(query: string) {
    const headers = { 'content-type': 'application/json', origin: 'http://localhost:3000', cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ') }
    const request = new Request('http://localhost/api/graphql', { method: 'POST', headers, body: JSON.stringify({ query }) })
    return (await (await current.run(this, () => GRAPHQL_POST(config)(request))).json()) as { data?: Record<string, unknown> | null; errors?: unknown[] }
  }

  login(email: string, password = PASSWORD) {
    return this.send('POST', '/users/login', { email, password })
  }

  // Password, then 2-step setup with the test secret. A code works once, so this uses the one of the half minute before:
  // `code()` is then still unused for this person, and `code(1)` after it. Set up again (after a reset): the next unused one.
  async enrol(email: string) {
    await this.login(email)
    const left = STEP - (Date.now() % STEP)
    if (left < 2_000) await new Promise((done) => setTimeout(done, left + 5)) // or that code could run out on the way
    const now = Math.floor(Date.now() / STEP)
    const step = Math.max(now - 1, (setUpWith.get(email) ?? 0) + 1)
    setUpWith.set(email, step)
    return this.send('POST', '/setup-totp', { secret: SECRET, token: code(step - now) })
  }

  // Which login this browser holds right now: 'totp', 'local-jwt' (password only) or null.
  async strategy(): Promise<string | null> {
    const { body } = await this.send('GET', '/users/me')
    return body.user?._strategy ?? null
  }
}
