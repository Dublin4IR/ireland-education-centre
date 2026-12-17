import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server.js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import nextConfig from '../next.config.mjs'
import { forget, one, recall, remember, safeNext, signInPath, withNext } from '../src/app/(frontend)/account/_lib/next'
import { dayIn, timeIn } from '../src/app/(frontend)/account/_lib/Time'

describe('"return to" after signing in', () => {
  it.each(['/', '/account', '/account/messages?before=1', '/courses/some-uni/msc-data', '/search?q=a%20b&level=master', '/account/saved?course=1&x=//evil.invalid'])('goes to %s', (path) => {
    expect(safeNext(path)).toBe(path)
  })

  const BAD: [string, unknown][] = [
    ['another host', '//evil.invalid'],
    ['three slashes', '///evil.invalid'],
    ['a backslash', '/\\evil.invalid'],
    ['a backslash first', '\\\\evil.invalid'],
    ['a backslash later', '/account\\..\\..\\evil.invalid'],
    ['a full address', 'https://evil.invalid/account'],
    ['a scheme without slashes', 'https:evil.invalid'],
    ['a script', 'javascript:alert(1)'],
    ['a script after a space', ' javascript:alert(1)'],
    ['data', 'data:text/html,x'],
    ['our own full address', 'http://our.invalid/account'],
    ['a tab between slashes', '/\t/evil.invalid'],
    ['a new line between slashes', '/\n/evil.invalid'],
    ['a carriage return', '/account\r\nSet-Cookie: a=b'],
    ['a NUL', '/\0/evil.invalid'],
    ['a C1 control character', '/\u0085/evil.invalid'],
    ['dots that end in two slashes', '/..//evil.invalid'],
    ['a dot that ends in two slashes', '/.//evil.invalid'],
    ['encoded dots that end in two slashes', '/%2e%2e//evil.invalid'],
    ['an encoded slash', '/%2Fevil.invalid'],
    ['an encoded backslash', '/%5Cevil.invalid'],
    ['encoded twice', '%252F%252Fevil.invalid'],
    ['two slashes inside', '/account//evil.invalid'],
    ['a name and password', '/@evil.invalid'],
    ['letters of another alphabet', '/\uFF0Fevil.invalid'],
    ['the API', '/api/accounts/logout'],
    ['the staff panel', '/admin'],
    ['a link out', '/go/bank'],
    ['sign-in itself', '/account/sign-in?next=/account'],
    ['sign-in behind dots', '/account/x/../sign-in'],
    ['sign-in, encoded', '/account/%73ign-in'],
    ['nothing', undefined],
    ['an empty text', ''],
    ['no slash', 'account'],
    ['a list', ['/account']],
  ]
  it.each(BAD)('refuses %s', (_, value) => {
    expect(safeNext(value)).toBe('/account')
    // As the sign-in page reads it from the address, encoded once.
    if (typeof value === 'string') expect(safeNext(new URL(`http://x${signInPath(value)}`).searchParams.get('next'))).toBe('/account')
  })

  it('is added to a link only when there is one', () => {
    expect(withNext('/account/sign-up', '/account')).toBe('/account/sign-up')
    expect(withNext('/account/sign-up', '/account/saved?course=1&x=2')).toBe('/account/sign-up?next=%2Faccount%2Fsaved%3Fcourse%3D1%26x%3D2')
    expect(withNext('/account/sign-in?done=confirmed', '/courses')).toBe('/account/sign-in?done=confirmed&next=%2Fcourses')
  })

  describe('kept in the browser during sign-up', () => {
    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })
    const storage = () => {
      const kept = new Map<string, string>()
      vi.stubGlobal('window', { localStorage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) } })
      return kept
    }
    it('is used once, and a later sign-up without one clears it', () => {
      const kept = storage()
      remember('/courses')
      expect([recall(), recall()]).toEqual(['/courses', '/account'])
      remember('/courses')
      remember('/account')
      expect(kept.size).toBe(0)
    })
    it('is checked again when read', () => {
      const kept = storage()
      remember('/courses')
      for (const odd of ['//evil.invalid', 'x', '/courses', `${Date.now() + 60_000} /courses`]) {
        kept.set('iec-next', odd.startsWith('//') ? `${Date.now()} ${odd}` : odd)
        expect(recall(), odd).toBe('/account')
      }
    })
    it('is gone after a day, and after a sign-in or sign-out', () => {
      vi.useFakeTimers()
      storage()
      remember('/courses')
      vi.advanceTimersByTime(23 * 3600_000)
      expect(recall()).toBe('/courses')
      remember('/courses')
      vi.advanceTimersByTime(24 * 3600_000)
      expect(recall()).toBe('/account')
      remember('/courses')
      forget()
      expect(recall()).toBe('/account')
    })
    it('a browser that keeps nothing is no error', () => {
      vi.stubGlobal('window', { get localStorage() { throw new Error('denied') } })
      expect(() => remember('/courses')).not.toThrow()
      expect(forget).not.toThrow()
      expect(recall()).toBe('/account')
    })
  })

  it('a name given twice counts as not given', () => {
    expect(one(['a', 'b'])).toBeUndefined()
    expect(one('a')).toBe('a')
  })
})

it.each(['/account', '/account/sign-in', '/account/confirm?token=x', '/account/confirm/?token=x', '/account/applications/1'])('%s is never shared, indexed or named to another site', async (path) => {
  const { headers } = await unstable_getResponseFromNextConfig({ url: `http://localhost:3000${path}`, nextConfig })
  expect(headers.get('cache-control')).toBe('private, no-store')
  expect(headers.get('x-robots-tag')).toBe('noindex')
  expect(headers.get('referrer-policy')).toBe('no-referrer')
})
// Seen only in a built site: with two copies, an API answer after the first page view had no field errors in it.
it('Next leaves the slash at the end of an address to src/proxy.ts', () => {
  expect(nextConfig.skipTrailingSlashRedirect).toBe(true)
})
it('pages and API routes share one copy of Payload', () => {
  expect(nextConfig.serverExternalPackages).toContain('payload')
})

it('other pages keep their own headers', async () => {
  const { headers } = await unstable_getResponseFromNextConfig({ url: 'http://localhost:3000/accounting', nextConfig })
  expect(headers.get('x-robots-tag')).toBeNull()
})

it('times are in the zone given, with its offset, and the day can differ', () => {
  const at = '2027-01-28T21:30:00.000Z'
  expect(timeIn('Europe/Dublin', at)).toMatch(/Thu.*28 Jan 2027.*21:30 GMT(\+0)?$/)
  expect(timeIn('Asia/Dhaka', at)).toMatch(/Fri.*29 Jan 2027.*03:30 GMT\+6$/)
  expect(dayIn('Europe/Dublin', at)).toMatch(/Thursday.*28 January 2027/)
  expect(dayIn('Asia/Dhaka', at)).toMatch(/Friday.*29 January 2027/)
  expect(timeIn('Europe/Dublin', '2027-07-01T09:00:00.000Z')).toMatch(/10:00 GMT\+1$/)
})
