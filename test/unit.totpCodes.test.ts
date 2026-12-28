import { Secret, TOTP } from 'otpauth'
import type { Endpoint } from 'payload'
import { expect, it } from 'vitest'
import { codeOf, guardTotpCodes } from '../src/staff/totpCodes'

const wide = (text: string) => [...text].map((d) => String.fromCharCode(0xff10 + Number(d))).join('')

// If the library ever takes another spelling, a used code could come back in it.
it('reads a code exactly as the library of payload-totp does', () => {
  const totp = new TOTP({ secret: Secret.fromBase32('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ') })
  const now = totp.generate()
  for (const token of [now, ` ${now}`, `${now} `, `${now}\n`, `${now.slice(0, 3)} ${now.slice(3)}`, `0${now}`, now.slice(1), wide(now), `+${now}`, '']) {
    expect(codeOf({ token }) !== null, JSON.stringify(token)).toBe(totp.validate({ token, window: 1 }) !== null)
  }
  expect(codeOf({ token: now })).toBe(now)
})

it('reads no code from anything else', () => {
  for (const body of [null, undefined, 'x', 123456, [], {}, { token: 123456 }, { token: ['123456'] }, { token: null }]) expect(codeOf(body)).toBeNull()
})

it('refuses to start without both routes of payload-totp', () => {
  const route = (path: string, method: Endpoint['method'] = 'post'): Endpoint => ({ path, method, handler: () => new Response() })
  expect(() => guardTotpCodes([route('/verify-totp')])).toThrow('/setup-totp not found')
  expect(() => guardTotpCodes([route('/setup-totp'), route('/verify-totp', 'get')])).toThrow('/verify-totp not found')
  expect(() => guardTotpCodes([route('/setup-totp'), route('/verify-totp')])).not.toThrow()
})
