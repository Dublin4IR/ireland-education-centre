import { describe, expect, it } from 'vitest'

// Where a person goes after a right 2-step code (L2, L3). `safeBack` in src/staff/back.ts takes what the address or the browser
// says, which anyone can write, and gives the page inside /admin, query included, or /admin. That both 2-step pages use it is
// checked in a browser.
const safeBack = async (value: unknown): Promise<string> => {
  const path = '../src/staff/back.ts' // loaded inside the test: every case fails by itself while the file is missing
  const { safeBack: run } = (await import(/* @vite-ignore */ path)) as { safeBack: (value: unknown) => string }
  return run(value)
}

describe('L3 a page of the admin panel is kept, query included', () => {
  it.each([
    '/admin/collections/quote-requests?limit=5',
    '/admin/collections/quote-requests',
    '/admin/collections/courses/0b6ab9a4-3f0e-4c39-9f0b-9c5a4a3d2f11',
    '/admin/collections/courses?limit=10&page=2&sort=-title&where[title][contains]=a%26b%20c',
    '/admin/globals/site-settings',
    '/admin/counts',
    '/admin/account',
    '/admin/collections/courses?search=/admin/logout', // these words only count in the path
    '/admin/collections/courses?next=https://evil.example',
    '/admin/collections/logout',
    '/admin/logout-notes',
  ])('%s', async (page) => {
    expect(await safeBack(page)).toBe(page)
  })
})

const HOME = /^\/admin\/?$/
const encoded = (text: string) => [...text].map((c) => `%${c.charCodeAt(0).toString(16)}`).join('')

describe('L2 a page of signing in or out is no way back', () => {
  for (const name of ['logout', 'logout-inactivity', 'login', 'forgot', 'reset', 'reset/abc123', 'verify-totp', 'setup-totp']) {
    const path = `/admin/${name}`
    const [first] = name
    it(`${path}, however it is written`, async () => {
      for (const back of [
        path,
        path.toUpperCase(),
        `/admin/${first.toUpperCase()}${name.slice(1)}`,
        `${path}/`,
        `${path}//`,
        `${path}?redirect=%2Fadmin%2Faccount`,
        `${path}/?x=1`,
        `${path}#x`,
        `/admin//${name}`,
        `/admin/./${name}`,
        `/admin/collections/../${name}`,
        `/admin/collections/%2e%2e/${name}`,
        `/admin/${encoded(first)}${name.slice(1)}`,
        `/admin/${encoded(name)}`,
        `/admin%2F${name}`,
        `/${encoded('admin')}/${name}`,
        encodeURIComponent(path),
        `/admin/${encodeURIComponent(encoded(first))}${name.slice(1)}`, // encoded twice
        ` ${path} `,
        `/admin/\t${name}`,
      ]) expect(await safeBack(back), JSON.stringify(back)).toMatch(HOME)
    })
  }
})

describe('L3 never outside /admin', () => {
  const OUTSIDE = [
    'https://evil.example', 'https://evil.example/admin', 'HTTPS://evil.example/admin/account', '//evil.example', '//evil.example/admin', '///evil.example/admin',
    '/\\evil.example', '\\\\evil.example/admin', '/\\/evil.example/admin', '/\t/evil.example/admin', '/\n/evil.example', '\u0000//evil.example', ' //evil.example',
    'javascript:alert(1)', 'JaVaScRiPt:alert(1)//admin', 'java\nscript:alert(1)', '/javascript:alert(1)', 'data:text/html,x', 'blob:http://localhost:3000/admin',
    'http://user:pw@localhost:3000/admin/account', 'https:evil.example', 'admin/account', '?x=1', '#x',
    '/admin/../account', '/admin/../../account', '/admin/./../account', '/admin/..//evil.example', '/admin/..\\account', '/admin/%2e%2e/account', '/admin/.%2E/account',
    '/admin/%2e%2e%2faccount', '/admin/..%2faccount', '/admin/%252e%252e/account',
    '/administrator', '/administrator/account', '/admin.evil.example', '/admin@evil.example', '/admin:80/x', '/account', '/api/users/me', '/', '', ' ',
  ]
  it.each(OUTSIDE)('%j, as it is and encoded once and twice', async (back) => {
    for (const text of [back, encodeURIComponent(back), encodeURIComponent(encodeURIComponent(back))]) expect(await safeBack(text), text).toMatch(HOME)
  })
  it('what is not one text', async () => {
    for (const back of [undefined, null, 1, true, {}, [], ['/admin/account'], ['/admin/account', 'https://evil.example'], { toString: () => '/admin/account' }]) {
      expect(await safeBack(back), JSON.stringify(back)).toMatch(HOME)
    }
  })
  it('a very long one is judged at once and makes no error', async () => {
    const from = performance.now()
    for (const back of [`/admin/${'a/'.repeat(100_000)}`, `/admin/${'%2e%2e/'.repeat(50_000)}account`, '/'.repeat(200_000)]) expect(await safeBack(back)).toMatch(/^\/admin(\/|$)/)
    expect(performance.now() - from).toBeLessThan(500)
  })
})
