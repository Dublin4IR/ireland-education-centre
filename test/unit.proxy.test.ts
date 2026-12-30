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
// A browser that is sent to //evil.example goes to that site. Vercel may send the address without our host.
it.each(['//evil.example/', '///evil.example/', '/\\evil.example/', '/\\/evil.example//', '/.//evil.example/', '/\t/evil.example/', '//evil.example/%2F/', '//'])('never sends %j to another site', (from) => {
  const to = new URL(proxy(new NextRequest(`http://localhost${from}`)).headers.get('location')!)
  expect(to.host).toBe('localhost')
  expect(new URL(to.href.slice(to.origin.length), 'http://localhost').host).toBe('localhost')
})
it.each(['/', '/pages/privacy', '/courses/a%20b/c', '/search', '/admin'])('lets %s through', (path) => {
  expect(proxy(new NextRequest(`http://localhost${path}`)).status).toBe(200)
})
// L3: the page asked for comes from an address anyone can write. Whatever is kept or passed on of it here, never another site.
it.each(['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)//evil.example', '/admin/..//evil.example'])('takes nothing over from redirect=%s', (to) => {
  for (const name of ['redirect', 'back']) {
    for (const page of ['/admin/login', '/admin/verify-totp', '/admin/setup-totp', '/admin/logout']) {
      for (const text of [to, encodeURIComponent(to)]) {
        const res = proxy(new NextRequest(`http://localhost${page}?${name}=${encodeURIComponent(text)}`))
        for (const [header, value] of res.headers) {
          // Next's own copy of the address or of the request's headers is not something a browser follows.
          if (header === 'location' || header === 'set-cookie' || header === 'refresh') expect(decodeURIComponent(decodeURIComponent(value)), `${page} ${header}`).not.toContain('evil.example')
        }
      }
    }
  }
})
