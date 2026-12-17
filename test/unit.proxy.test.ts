import { NextRequest } from 'next/server'
import { expect, it } from 'vitest'
import { proxy } from '../src/proxy'

// Without this header the 2-step setup page redirected to itself 8+ times (checked by hand, 14 Dec 2026).
it('passes the path to payload-totp in x-pathname', () => {
  const res = proxy(new NextRequest('http://localhost/admin/setup-totp?back=%2Fadmin'))
  expect(res.headers.get('x-pathname')).toBe('/admin/setup-totp')
})

// A broken percent sign in the address gave a bare 500 (checked on the running site, 17 Dec 2026).
it.each(['/pages/%ZZ', '/universities/%E0%A4%A', '/courses/%/x', '/%C0%80%'])('answers %s with 400, not 500', (path) => {
  expect(proxy(new NextRequest(`http://localhost${path}`)).status).toBe(400)
})
// The redirect is made here, so that next.config.mjs adds its headers (an account address can hold a token).
it.each([['/account/confirm/?token=abc', '/account/confirm?token=abc'], ['/courses/', '/courses'], ['/a/b//', '/a/b']])('sends %s to %s', (from, to) => {
  const res = proxy(new NextRequest(`http://localhost${from}`))
  expect(res.status).toBe(308)
  expect(res.headers.get('location')).toBe(`http://localhost${to}`)
})
it.each(['/', '/pages/privacy', '/courses/a%20b/c', '/search', '/admin'])('lets %s through', (path) => {
  expect(proxy(new NextRequest(`http://localhost${path}`)).status).toBe(200)
})
