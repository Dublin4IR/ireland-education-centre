import type { Payload } from 'payload'
import type { ReactElement } from 'react'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { keepAccountsOutOfAdmin } from '../src/accounts/keepOutOfAdmin'
import { openWindow, studentBrowser } from './accountPages.helpers'
import { waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { withSettings } from './public.helpers'
import { buttonsIn, drawn, linksIn, sentTo, wordsIn } from './r4b.helpers'
import AccountLayout from '../src/app/(frontend)/account/layout'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// M2: /admin says who is signed in. Each test says what it was on the base (6908bca).
// Assumed, all from "Settled before the start": `keepAccountsOutOfAdmin(headers)` sends by `redirect`, the page's address is
// /account/staff-only, it is outside the (student) group, and it sends everybody else to /admin.

const PAGE = '/account/staff-only'
const ADMIN = ['/admin', '/admin/login', '/admin/logout'] as const
const files = import.meta.glob<{ default: (props: never) => unknown }>('../src/app/(frontend)/**/staff-only/page.tsx')

let payload: Payload
let restore: () => Promise<unknown>
type Person = Awaited<ReturnType<typeof studentBrowser>>
let student: Person
let company: Person
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  student = await studentBrowser(payload)
  company = await studentBrowser(payload, { kind: 'company', dateOfBirth: null })
}, 120_000)
afterAll(async () => {
  await restore()
  await payload.destroy()
})

const door = (who: Browser, path: string) => sentTo(() => who.visit(() => keepAccountsOutOfAdmin(who.headers({ 'x-pathname': path }))))
const view = async () => {
  const found = Object.keys(files)
  if (found.length !== 1) throw new Error(`${found.length} pages at ${PAGE}`)
  expect(found[0], 'or the student layout and its rules stand around it').not.toContain('(student)')
  return (await files[found[0]]()).default
}
const make = async (query: Record<string, string> = {}) => {
  const View = await view()
  return AccountLayout({ children: (await View({ params: Promise.resolve({}), searchParams: Promise.resolve(query) } as never)) as ReactElement })
}
const page = (who: Browser, query?: Record<string, string>) => drawn(who, () => make(query))
// Goes where it is sent, as a browser does. `/admin` here stands for the staff sign-in or the panel: Payload's part.
const follow = async (who: Browser, start: string) => {
  const seen = [start]
  for (let at = start; seen.length < 6; seen.push(at)) {
    const { pathname } = new URL(at, 'http://localhost:3000')
    const next = pathname === PAGE ? await sentTo(() => page(who)) : pathname.startsWith('/admin') ? await door(who, pathname) : null
    if (!next) return seen
    at = next
  }
  throw new Error(`goes round: ${seen.join(' > ')}`)
}

describe('a student or company person at the staff door', () => {
  // red on the base: they land on the home page without a word
  it('goes to the page that says so, from all three addresses and from the 2-step pages, and stays there', async () => {
    for (const who of [student, company]) for (const path of [...ADMIN, '/admin/setup-totp', '/admin/verify-totp', '/admin/collections/users']) expect(await follow(who, path), path).toEqual([path, PAGE])
  })

  // red on the base
  it('reads who they are, that it is for IEC staff, and has the two ways on', async () => {
    const all = await page(student)
    expect(wordsIn(all, 'main')).toMatch(/signed in as a student/i)
    expect(wordsIn(all, 'main')).toMatch(/IEC staff/)
    expect(linksIn(all, 'main')['Your account']).toBe('/account')
    expect(buttonsIn(all, 'main')).toContain('Sign out')
    const other = await page(company)
    expect(wordsIn(other, 'main')).toMatch(/signed in (for|as) a company/i)
    expect(wordsIn(other, 'main')).not.toMatch(/as a student/i)
    expect(wordsIn(other, 'main')).toMatch(/IEC staff/)
    // /account sends a company person on to their own page, so either address is honest.
    expect(['/account', '/account/company']).toContain(linksIn(other, 'main')['Your account'])
    for (const html of [all, other]) expect(html).not.toMatch(/authenticator|setup-totp/i)
  })

  // red on the base
  it('a hostile address after the ? changes nothing on it', async () => {
    const evil = 'https://evil.test.invalid/x'
    const html = await page(student, { next: evil, redirect: evil, kind: 'company', done: '<script>alert(1)</script>' })
    expect(html).not.toContain('evil.test.invalid')
    expect(html).not.toContain('<script>alert(1)')
    expect(wordsIn(html, 'main')).toMatch(/signed in as a student/i)
  })

  // red on the base. The "Sign out" of the page itself, not the one in the menu.
  it('signs out there, and then the staff sign-in opens', async () => {
    for (const more of [{}, { kind: 'company', dateOfBirth: null }]) {
      const who = await studentBrowser(payload, more)
      await view()
      const tab = await openWindow()
      try {
        await tab.show(who, PAGE, () => who.visit(() => make()))
        const button = [...tab.window.document.querySelectorAll('main button')].find((b) => b.textContent === 'Sign out')
        expect(button, tab.text() ?? '').toBeDefined()
        ;(button as unknown as HTMLButtonElement).click()
        const to = await tab.goes()
        expect(tab.sent.filter((s) => s.includes('logout'))).toEqual(['POST /accounts/logout'])
        const way = await follow(who, to)
        expect(way.at(-1), way.join(' > ')).toMatch(/^\/admin(\/login)?(\?|$)/)
      } finally {
        await tab.close()
      }
    }
  })
})

describe('everybody else', () => {
  // green on the base
  it('visitors and staff, with 2-step or without, are let through on all three addresses', async () => {
    const half = new Browser()
    await half.login((await newStaff(payload, 'sales')).email)
    expect(half.jar.size).toBeGreaterThan(0)
    const broken = new Browser()
    broken.jar.set('payload-token', 'a.b.c')
    for (const who of [new Browser(), broken, half, await staffBrowser(payload, 'admin'), await staffBrowser(payload, 'editor')]) for (const path of ADMIN) expect(await door(who, path), path).toBeNull()
  })

  // red on the base: there is no such page
  it('who opens the page and is no student or company person is sent to /admin, and it ends there', async () => {
    const half = new Browser()
    await half.login((await newStaff(payload, 'adviser')).email)
    const ended = await studentBrowser(payload)
    await payload.db.pool.query('DELETE FROM accounts_sessions WHERE _parent_id = $1', [ended.id])
    const deleted = await studentBrowser(payload)
    await payload.db.pool.query('DELETE FROM accounts WHERE id = $1', [deleted.id])
    for (const who of [new Browser(), half, await staffBrowser(payload, 'admin'), ended, deleted]) expect(await follow(who, PAGE)).toEqual([PAGE, '/admin'])
  })

  // green on the base
  it('a login that ended is a visitor at the staff door', async () => {
    const ended = await studentBrowser(payload)
    await payload.db.pool.query('DELETE FROM accounts_sessions WHERE _parent_id = $1', [ended.id])
    for (const path of ADMIN) expect(await door(ended, path)).toBeNull()
  })
})
