import { NextRequest } from 'next/server'
import { expect, it } from 'vitest'
import { proxy } from '../src/proxy'

// Without this header the 2-step setup page redirected to itself 8+ times (checked by hand, 14 Dec 2026).
it('passes the path to payload-totp in x-pathname', () => {
  const res = proxy(new NextRequest('http://localhost/admin/setup-totp?back=%2Fadmin'))
  expect(res.headers.get('x-pathname')).toBe('/admin/setup-totp')
})
