import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { waiting } from './accounts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, PASSWORD, SECRET } from './http'

// The site on https, for the whole file: the address is read once, when the app loads.
const { SITE, twoStep } = vi.hoisted(() => {
  process.env.SITE_URL = 'https://iec.test.invalid'
  return { SITE: process.env.SITE_URL, twoStep: [] as unknown[] }
})
vi.mock('next/headers.js', async () => {
  const { nextHeaders } = await import('./http')
  const cookies = async () => {
    const jar = await nextHeaders.cookies()
    return { ...jar, set: (name: string, value: string, options?: { secure?: boolean }) => (twoStep.push([name, options?.secure]), jar.set(name, value)) }
  }
  return { ...nextHeaders, cookies }
})
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())

it('K11 on https every staff cookie is Secure: sign-in, 2-step, refresh and sign-out', async () => {
  const { email } = await newStaff(payload, 'editor')
  const b = new Browser()
  const send = async (path: string, body: object = {}) => {
    const res = await b.fetch('POST', path, JSON.stringify(body), { origin: SITE })
    expect(res.status, path).toBe(200)
    return res.headers.getSetCookie()
  }
  const seen: Record<string, string[]> = {
    login: await send('/users/login', { email, password: PASSWORD }),
    setup: await send('/setup-totp', { secret: SECRET, token: code() }),
    refresh: await send('/users/refresh-token'),
    logout: await send('/users/logout'),
  }
  for (const what of ['login', 'refresh', 'logout']) expect(seen[what].length, what).toBeGreaterThan(0)
  for (const [what, cookies] of Object.entries(seen)) for (const cookie of cookies) expect(cookie, what).toMatch(/; Secure/i)
  expect(twoStep.length + seen.setup.length, 'the 2-step cookie').toBeGreaterThan(0)
  for (const cookie of twoStep) expect(cookie).toEqual(['payload-totp', true])
})
