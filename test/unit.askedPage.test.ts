import { NextRequest } from 'next/server'
import { expect, it } from 'vitest'
import { proxy } from '../src/proxy'
import { askedAtLogin } from '../src/staff/back'

// How the page asked for gets to the 2-step pages (L3): from the sign-in page the request came from, or from the header the add-on reads.
const from = (redirect: string) => askedAtLogin(`https://iec.example/admin/login?redirect=${encodeURIComponent(redirect)}`)

it('is read from the sign-in page before, query included', () => {
  expect(from('/admin/collections/quote-requests?limit=5')).toBe('/admin/collections/quote-requests?limit=5')
})
it('is /admin for a hostile one, for another page and for none', () => {
  for (const to of ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '/admin/../account', '/administrator', '/admin/logout']) expect(from(to), to).toBe('/admin')
  for (const referer of [null, '', 'x', 'https://iec.example/admin/login', 'https://iec.example/admin/counts?redirect=/admin/account']) expect(askedAtLogin(referer), String(referer)).toBe('/admin')
})
it('the header holds the query for pages of the panel, never for the two 2-step pages or a page outside', () => {
  const header = (path: string) => proxy(new NextRequest(`http://localhost${path}`)).headers.get('x-pathname')
  expect(header('/admin/collections/quote-requests?limit=5')).toBe('/admin/collections/quote-requests?limit=5')
  expect(header('/admin/verify-totp?back=%2Fadmin')).toBe('/admin/verify-totp') // or the add-on redirects for ever
  expect(header('/admin/setup-totp?back=%2Fadmin')).toBe('/admin/setup-totp')
  expect(header('/account/confirm?token=abc')).toBe('/account/confirm')
})
