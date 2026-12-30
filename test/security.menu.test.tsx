import type { Payload } from 'payload'
import { renderToReadableStream } from 'react-dom/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { studentBrowser, ask } from './accountPages.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import Layout from '../src/app/(frontend)/(site)/layout'
import { HomePage, withSettings } from './public.helpers'

// M1: the menu on every page says who is signed in. The settings and the footer beside it come from a cache that everybody
// shares, so here that cache is a real one: what one visitor put in, the next one gets.
const shared = vi.hoisted(() => new Map<string, unknown>())
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({
  revalidateTag: vi.fn(),
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, parts: string[]) => async (...a: unknown[]) => {
    const key = JSON.stringify([parts, a])
    if (!shared.has(key)) shared.set(key, await fn(...a))
    return shared.get(key)
  },
}))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))

let payload: Payload
let restore: () => Promise<void>
beforeAll(async () => {
  payload = await payloadInstance()
  restore = await withSettings(payload)
})
afterAll(async () => {
  await restore()
  await payload.destroy()
})
beforeEach(() => shared.clear())

const menu = (page: string) => page.match(/<header>.*?<\/header>/s)![0]
// As the server draws it, which waits for the parts that only somebody who is signed in loads.
const home = async (who: Browser) => {
  const stream = await renderToReadableStream(await who.visit(async () => Layout({ children: await HomePage() })))
  await stream.allReady
  return new Response(stream).text()
}
const NAME = 'Zqname Of A Student'

describe('who sees what in the menu of a public page', () => {
  const cases: [string, () => Promise<Browser>, string[], string[]][] = [
    ['a visitor', async () => new Browser(), ['href="/account/sign-in"'], ['Your account', 'Sign out', 'Staff area']],
    ['a student', () => studentBrowser(payload), ['href="/account">Your account', '>Sign out</button>'], ['Sign in', 'Staff area']],
    ['a company person', () => studentBrowser(payload, { kind: 'company', dateOfBirth: null }), ['href="/account/company">Your account', '>Sign out</button>'], ['Sign in', 'Staff area']],
    ['an Adviser', () => staffBrowser(payload, 'adviser'), ['href="/admin">Staff area'], ['Sign in', 'Sign out', 'Your account']],
    [
      'staff before the 2-step code',
      async () => {
        const b = new Browser()
        await b.login((await newStaff(payload, 'adviser')).email)
        return b
      },
      ['href="/account/sign-in"'],
      ['Staff area', 'Your account'],
    ],
    [
      'a login that has ended',
      async () => {
        const b = await studentBrowser(payload)
        await payload.db.pool.query('DELETE FROM accounts_sessions WHERE _parent_id = $1', [b.id])
        return b
      },
      ['href="/account/sign-in"'],
      ['Your account', 'Sign out'],
    ],
    ['an invented login', async () => { const b = new Browser(); b.jar.set('payload-token', 'x.y.z'); return b }, ['href="/account/sign-in"'], ['Your account', 'Sign out']],
  ]
  it.each(cases)('%s', async (_, make, has, hasNot) => {
    const seen = menu(await home(await make()))
    for (const part of has) expect(seen).toContain(part)
    for (const part of hasNot) expect(seen).not.toContain(part)
  })
})

describe('nothing of a login gets into the shared cache', () => {
  it.each([['student first', true], ['visitor first', false]])('%s: the visitor gets the page of a visitor', async (_, studentFirst) => {
    const alone = await home(new Browser())
    shared.clear()
    const student = await studentBrowser(payload, { name: NAME })
    const pages: Record<string, string> = {}
    for (const who of studentFirst ? ['student', 'visitor'] : ['visitor', 'student']) pages[who] = await home(who === 'student' ? student : new Browser())
    expect(pages.visitor).toBe(alone)
    expect(menu(pages.student)).toContain('Your account')
    expect(shared.size).toBeGreaterThan(1)
    const kept = JSON.stringify([...shared])
    for (const secret of [student.id, student.email, NAME, student.jar.get('payload-token')!]) expect(kept).not.toContain(secret)
  })
})

// A measured budget: reads of the database for one page.
describe('what the menu costs', () => {
  const reads = async (who: Browser) => {
    const spy = vi.spyOn(payload.db.pool, 'query')
    try {
      await home(who)
      return spy.mock.calls.map(([query]) => String((query as { text?: string }).text ?? query))
    } finally {
      spy.mockRestore()
    }
  }
  it('no login cookie: no read more, and none of a login; with one: one more', async () => {
    const student = await studentBrowser(payload)
    await home(new Browser()) // fills the shared cache
    const visitor = await reads(new Browser())
    expect(visitor.length).toBeGreaterThan(0) // the number of the site's version, at least
    expect(visitor.join()).not.toMatch(/"(accounts|users)"/)
    const signedIn = await reads(student)
    expect(signedIn.length - visitor.length, signedIn.join('\n')).toBe(1)
    expect(signedIn.filter((text) => /"accounts"/.test(text))).toHaveLength(1)
  })
})

it('the account pages have the same menu, also the ones that need no login', async () => {
  const student = await studentBrowser(payload)
  const { html } = await import('./public.helpers')
  for (const address of ['/account/forgot-password', '/account/profile']) expect(menu(html((await ask(student, address)).page!))).toContain('Your account')
})
