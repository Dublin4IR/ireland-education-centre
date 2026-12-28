import type { Payload } from 'payload'
import { newStaff } from './helpers'
import { Browser, code } from './http'
import { anyAddress } from './signIn.helpers'

// For the tests of the 2-step codes. Each code comes from a visitor address of its own unless one is given; the address
// only counts when the test file sets VERCEL.

type Options = { ip?: string; path?: '/verify-totp' | '/setup-totp'; more?: object; headers?: Record<string, string> }
export const enter = async (browser: Browser, token: unknown, { ip = anyAddress(), path = '/verify-totp', more = {}, headers = {} }: Options = {}) => {
  const res = await browser.fetch('POST', path, JSON.stringify({ token, ...more }), { 'x-vercel-forwarded-for': ip, ...headers })
  return { status: res.status, body: (await res.json()) as { ok?: boolean; message?: string }, retryAfter: res.headers.get('retry-after') }
}
export type Answer = Awaited<ReturnType<typeof enter>>

// Not the right code of a neighbouring half minute either.
export const wrongCode = () => String((Number(code()) + 500_000) % 1_000_000).padStart(6, '0')

// A new session with the password only.
export const session = async (email: string) => {
  const browser = new Browser()
  const { status } = await browser.login(email)
  if (status !== 200) throw new Error(`sign-in answered ${status}`)
  return browser
}

// Somebody who set up 2-step half a minute ago, and has not used `code()` yet.
export const enrolled = async (payload: Payload, role: Parameters<typeof newStaff>[1] = 'editor') => {
  const { id, email } = await newStaff(payload, role)
  const { body } = await new Browser().enrol(email)
  if (!body.ok) throw new Error(`setup answered ${JSON.stringify(body)}`)
  return { id: String(id), email }
}
