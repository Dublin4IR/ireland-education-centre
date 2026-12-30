// @vitest-environment happy-dom
import { act, type ComponentType, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The "Sign out" button of the two 2-step pages (L1) in a fake browser: `SignOut` in src/components/SignOut.tsx, no props.
// It may leave by the router or by the browser. `logOut` of the fake admin panel does what Payload's does: it swallows every failure.
const seenBy = vi.hoisted(() => ({ toasts: [] as string[], went: [] as string[] }))
const go = (to: unknown) => void seenBy.went.push(String(to))
vi.mock('@payloadcms/ui', () => ({
  Button: ({ children, onClick, disabled, type = 'button' }: { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit' }) => <button type={type} onClick={onClick} disabled={disabled}>{children}</button>,
  toast: { success: () => undefined, error: (text: string) => void seenBy.toasts.push(text) },
  useAuth: () => ({
    user: { id: 'u1', collection: 'users' },
    logOut: async () => {
      await fetch('/api/users/logout', { method: 'POST' }).catch(() => undefined)
      return true
    },
  }),
  useConfig: () => ({ config: { routes: { api: '/api', admin: '/admin' }, serverURL: '' } }),
  useRouteTransition: () => ({ startRouteTransition: (run: () => void) => run() }),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ push: go, replace: go, refresh: () => undefined }) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let sent: string[]
let answer: () => Promise<Response>
let box: HTMLElement
let root: Root
beforeEach(async () => {
  sent = []
  seenBy.toasts.length = seenBy.went.length = 0
  answer = async () => Response.json({ message: 'You have been logged out successfully.' })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => (sent.push(`${init?.method} ${url}`), answer())))
  const at = { origin: 'http://localhost:3000', pathname: '/admin/verify-totp', assign: go, replace: go, reload: () => go('reload') }
  vi.stubGlobal('location', new Proxy(at, { set: (_, name, value) => (name === 'href' && go(value), true) }))
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  const path = '../src/components/SignOut.tsx'
  const { SignOut } = (await import(/* @vite-ignore */ path)) as { SignOut: ComponentType }
  await act(async () => root.render(<SignOut />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})

const button = () => [...document.querySelectorAll('button')].find((b) => /^sign out$/i.test(b.textContent?.trim() ?? ''))
const press = () => act(async () => button()!.click())
const SIGN_IN = [expect.stringMatching(/^(http:\/\/localhost:3000)?\/admin\/login$/)] // no way back in it: L3, forgotten after signing out

it('is a real button, so the keyboard reaches it, and does nothing by itself', () => {
  expect(button()).toBeDefined()
  expect(button()!.tabIndex).toBe(0)
  expect([sent, seenBy.went]).toEqual([[], []])
})

it('ends the login on the server first, then goes to the staff sign-in page', async () => {
  const slow = Promise.withResolvers<Response>()
  answer = () => slow.promise
  await press()
  expect(sent).toEqual([expect.stringMatching(/^POST (http:\/\/localhost:3000)?\/api\/users\/logout$/)])
  expect(seenBy.went, 'before the server answered').toEqual([])
  await act(async () => slow.resolve(Response.json({ message: 'ok' })))
  expect(seenBy.went).toEqual(SIGN_IN)
})

it('pressed twice it signs out once', async () => {
  const slow = Promise.withResolvers<Response>()
  answer = () => slow.promise
  await press()
  await press()
  expect(sent).toHaveLength(1)
  await act(async () => slow.resolve(Response.json({ message: 'ok' })))
  expect(seenBy.went).toEqual(SIGN_IN)
})

it('a login that has ended already (400, no user) is signed out too', async () => {
  answer = async () => Response.json({ errors: [{ message: 'No User' }] }, { status: 400 })
  await press()
  expect(seenBy.went).toEqual(SIGN_IN)
})

it.each([
  ['no answer', async () => Promise.reject(new TypeError('Failed to fetch'))],
  ['a server error', async () => new Response('<html>', { status: 502 })],
])('%s: says that it did not work, stays, and can be pressed again', async (_, bad) => {
  answer = bad
  await press()
  expect(seenBy.went, 'the login may still be open').toEqual([])
  expect(`${seenBy.toasts.join()} ${document.body.textContent}`).toMatch(/not (work|signed out)|try again/i)
  answer = async () => Response.json({ message: 'ok' })
  await press()
  expect(seenBy.went).toEqual(SIGN_IN)
})
