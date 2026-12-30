import { jwtSign, type Payload } from 'payload'
import type { ReactElement } from 'react'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { studentBrowser } from './accountPages.helpers'
import { waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { HomePage, routes, seed, withSettings } from './public.helpers'
import { buttonsIn, drawn, kept, linksIn } from './r4b.helpers'
import { watch } from './route.helpers'
import Layout from '../src/app/(frontend)/(site)/layout'
import NotFound from '../src/app/(frontend)/(site)/not-found'

vi.mock('next/headers.js', async () => (await import('./r4b.helpers')).guardedHeaders((await import('./http')).nextHeaders))
vi.mock('next/cache', async () => (await import('./r4b.helpers')).cacheForAll)
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('react', async (original) => ({ ...(await original<object>()), cache: (await import('./r4b.helpers')).perRequest }))

// M1: the menu knows who is here, and nobody else ever sees it. Each test says what it was on the base (6908bca).
// Assumed: the menu is in the page's <header> and is drawn by the server ("Settled before the start"); "Sign out" is a button.
// Parts may be async or wait in <Suspense>: the whole answer is read.

type Page = ReturnType<typeof routes>[number]
let payload: Payload
let restore: () => Promise<unknown>
let pages: Page[]
type Person = Awaited<ReturnType<typeof studentBrowser>>
let one: Person
let two: Person
let company: Person
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  pages = [...routes(await seed(payload)), ['a page that is not there', NotFound, {}] as Page]
  one = await studentBrowser(payload, { name: 'Zebedee Firstperson' })
  two = await studentBrowser(payload, { name: 'Quentina Secondperson' })
  company = await studentBrowser(payload, { name: 'Wolfram Companyperson', kind: 'company', dateOfBirth: null })
}, 120_000)
afterAll(async () => {
  await restore()
  await payload.destroy()
})
beforeEach(() => kept.clear())

const open = (who: Browser, [, View, props]: Page) =>
  drawn(who, async () => {
    const children = (await View({ params: Promise.resolve(props.params ?? {}), searchParams: Promise.resolve(props.searchParams ?? {}) } as never)) as ReactElement
    return Layout({ children })
  })
const home: Page = ['/', HomePage, {}]
const withCookie = (value: string, name = 'payload-token') => {
  const browser = new Browser()
  browser.jar.set(name, value)
  return browser
}
const tokenOf = (who: Browser) => who.jar.get('payload-token')!
const menu = (html: string) => {
  const links = linksIn(html, 'header')
  return { signIn: links['Sign in'], account: links['Your account'], staff: links['Staff area'], signOut: buttonsIn(html, 'header').filter((b) => b === 'Sign out').length }
}
const VISITOR = { signIn: '/account/sign-in', account: undefined, staff: undefined, signOut: 0 }
const STUDENT = { signIn: undefined, account: '/account', staff: undefined, signOut: 1 }
const COMPANY = { ...STUDENT, account: '/account/company' }
const traces = (who: Person) => [who.id, who.email, 'Firstperson', 'Secondperson', 'Companyperson', tokenOf(who)]

describe('who is here', () => {
  // red on the base
  it('a student and a company person see "Your account" and "Sign out" on every public page', async () => {
    for (const page of pages) {
      expect(menu(await open(one, page)), page[0]).toEqual(STUDENT)
      expect(menu(await open(company, page)), page[0]).toEqual(COMPANY)
    }
  })

  // red on the base
  it('staff see "Staff area" and no "Sign out"', async () => {
    const admin = await staffBrowser(payload, 'admin')
    expect(menu(await open(admin, home))).toEqual({ signIn: undefined, account: undefined, staff: '/admin', signOut: 0 })
  })

  // green on the base. Open: whether staff who gave no code yet read "Sign in" or "Staff area". They are no student.
  it('staff without the 2-step code are not taken for a student', async () => {
    const half = new Browser()
    await half.login((await newStaff(payload, 'admin')).email)
    expect(menu(await open(half, home))).toMatchObject({ account: undefined, signOut: 0 })
  })

  // green on the base
  it('a visitor sees "Sign in" on every public page', async () => {
    for (const page of pages) expect(menu(await open(new Browser(), page)), page[0]).toEqual(VISITOR)
  })
})

describe('nothing of a login gets to anybody else', () => {
  // red on the base (the student's own menu); the visitor's half is what must stay
  it('student, then visitor, and visitor, then student, on each page', async () => {
    for (const page of pages) {
      kept.clear()
      const first = await open(one, page)
      const after = await open(new Browser(), page)
      kept.clear()
      const before = await open(new Browser(), page)
      const second = await open(one, page)
      expect(after, `${page[0]}: the visitor's page is the same, whoever came before`).toBe(before)
      for (const trace of traces(one)) expect(after, page[0]).not.toContain(trace)
      expect([menu(first), menu(second)], page[0]).toEqual([STUDENT, STUDENT])
    }
  })

  // red on the base (the menu)
  it('two students and a company person one after the other, and at the same moment', async () => {
    const people = [one, two, company, new Browser(), two, one]
    const want = [STUDENT, STUDENT, COMPANY, VISITOR, STUDENT, STUDENT]
    const inTurn: string[] = []
    for (const who of people) inTurn.push(await open(who, home))
    kept.clear()
    const together = await Promise.all(people.map((who) => open(who, home)))
    for (const answers of [inTurn, together]) {
      expect(answers.map(menu)).toEqual(want)
      for (const [i, who] of people.entries()) for (const other of [one, two, company]) if (other !== who) for (const trace of [other.id, other.email, tokenOf(other)]) expect(answers[i]).not.toContain(trace)
    }
  })

  // green on the base
  it('the cache for everybody holds the same entries after a student as after a visitor, and no word of the student', async () => {
    for (const page of pages) {
      kept.clear()
      await open(new Browser(), page)
      const visitor = [...kept.keys()].sort()
      kept.clear()
      await open(one, page)
      expect([...kept.keys()].sort(), page[0]).toEqual(visitor)
      const all = JSON.stringify([...kept])
      for (const trace of traces(one)) expect(all, page[0]).not.toContain(trace)
    }
  })

  // green on the base
  it('the login cookie itself, the name and the email are in no page, not even in the own one', async () => {
    const html = await open(one, home)
    for (const secret of [tokenOf(one), one.email, 'Firstperson']) expect(html).not.toContain(secret)
  })
})

describe('a login that does not count', () => {
  const sign = async (more: object, secret = payload.secret, tokenExpiration = 3600) => (await jwtSign({ fieldsToSign: { id: one.id, collection: 'accounts', email: one.email, ...more }, secret, tokenExpiration })).token

  // green on the base
  it('a broken, expired or foreign cookie: the menu of a visitor, and no error', async () => {
    const [head, body, mac] = tokenOf(one).split('.')
    const { sid } = JSON.parse(Buffer.from(body, 'base64url').toString())
    const ours = await sign({ sid })
    expect((await withCookie(ours).send('GET', '/accounts/me')).body.user?.id, 'a token made here is a real one, or nothing is tested').toBe(one.id)
    const cookies: Record<string, string> = {
      empty: '',
      'one letter': 'x',
      'three parts of nothing': 'a.b.c',
      'the text null inside': `${head}.${Buffer.from('null').toString('base64url')}.${mac}`,
      'a changed end': `${head}.${body}.${mac.split('').reverse().join('')}`,
      'no signature': `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${body}.`,
      expired: await sign({ sid }, payload.secret, -60),
      'signed by somebody else': await sign({ sid }, 'another-secret'),
      'no session': await sign({}),
      'an invented session': await sign({ sid: crypto.randomUUID() }),
      'an id that is none': await sign({ sid, id: "x' OR 1=1 --" }),
      'the id of nobody': await sign({ sid, id: crypto.randomUUID() }),
      'the wrong collection': await sign({ sid, collection: 'users' }),
      'a collection that is none': await sign({ sid, collection: 'nothing' }),
      '20,000 letters': 'x'.repeat(20_000),
      markup: '"><script>alert(1)</script>',
    }
    for (const [what, value] of Object.entries(cookies)) {
      const html = await open(withCookie(value), home)
      expect(menu(html), what).toEqual(VISITOR)
      if (value.length > 20) expect(html, what).not.toContain(value)
    }
  })

  // red on the base: the menu before the login ends
  it('a login that ended elsewhere, a deleted account and staff who left: a visitor at the next page', async () => {
    const [ended, deleted] = [await studentBrowser(payload), await studentBrowser(payload)]
    const boss = await staffBrowser(payload, 'admin')
    const left = await staffBrowser(payload, 'editor')
    const before = [menu(await open(ended, home)), menu(await open(deleted, home)), menu(await open(left, home)).staff]
    await payload.db.pool.query('DELETE FROM accounts_sessions WHERE _parent_id = $1', [ended.id])
    await payload.db.pool.query('DELETE FROM accounts WHERE id = $1', [deleted.id])
    expect((await boss.send('PATCH', `/users/${left.id}`, { deactivatedAt: new Date().toISOString() })).status).toBe(200)
    for (const who of [ended, deleted, left]) expect(menu(await open(who, home))).toEqual(VISITOR)
    expect(before).toEqual([STUDENT, STUDENT, '/admin'])
  })

  // red on the base: the menu before signing out
  it('after signing out the same browser sees "Sign in"', async () => {
    const who = await studentBrowser(payload)
    const before = menu(await open(who, home))
    expect((await who.send('POST', '/accounts/logout', {})).status).toBe(200)
    expect(menu(await open(who, home))).toEqual(VISITOR)
    expect(before).toEqual(STUDENT)
  })
})

describe('what it costs', () => {
  const reads = async (who: Browser, page: Page) => (await watch(payload, () => open(who, page))).queries.map((q) => q.text.slice(0, 200))

  // green on the base: a page whose answers are kept asks the database once, for the number of the site's version
  it('without a login cookie not one more read, also with other cookies', async () => {
    const analytics = withCookie('1', 'theme')
    analytics.jar.set('payload-theme', 'dark')
    for (const page of pages.filter(([path]) => !path.startsWith('/search'))) {
      await open(new Browser(), page)
      for (const who of [new Browser(), analytics]) expect(await reads(who, page), page[0]).toEqual([expect.stringContaining('site_version')])
    }
  })

  // green on the base. "One more read" is what Payload needs to say who a login is.
  it('with a login cookie at most the one read that says who it is', async () => {
    const admin = await staffBrowser(payload, 'admin')
    for (const [who, person] of [['a student', one], ['a company person', company], ['staff', admin], ['a broken cookie', withCookie('x')]] as const) {
      const asking = (await watch(payload, () => person.visit(() => payload.auth({ headers: person.headers() })))).queries.length
      if (who !== 'staff') expect(asking, who).toBeLessThanOrEqual(1)
      await open(new Browser(), home)
      const all = await reads(person, home)
      expect(all.length, `${who}: ${all.join('\n')}`).toBeLessThanOrEqual(1 + Math.max(1, asking))
    }
  })
})
