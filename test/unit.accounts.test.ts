import { afterEach, describe, expect, it, vi } from 'vitest'
import { emails } from '../src/accounts/emails'
import { birthDateError, cleanEmail, nameError, passwordError, phoneError } from '../src/accounts/rules'
import { clientAddress } from '../src/db/formRate'

afterEach(() => void vi.unstubAllEnvs())

describe('date of birth (18 by the Dublin date)', () => {
  const ok = (day: string, now: string) => birthDateError(day, new Date(now)) === null
  it('lets a person in on their 18th birthday, not the day before', () => {
    expect(ok('2008-06-15', '2026-06-14T12:00:00Z')).toBe(false)
    expect(ok('2008-06-15', '2026-06-15T12:00:00Z')).toBe(true)
  })
  it('uses the Dublin day, not the UTC day: summer time starts it an hour earlier', () => {
    expect(ok('2008-06-15', '2026-06-14T22:59:59Z')).toBe(false)
    expect(ok('2008-06-15', '2026-06-14T23:00:00Z')).toBe(true)
    expect(ok('2008-12-15', '2026-12-14T23:59:59Z')).toBe(false) // winter: Dublin is on UTC
    expect(ok('2008-12-15', '2026-12-15T00:00:00Z')).toBe(true)
  })
  it('born on 29 February: 18 from 1 March', () => {
    expect(ok('2008-02-29', '2026-02-28T12:00:00Z')).toBe(false)
    expect(ok('2008-02-29', '2026-03-01T12:00:00Z')).toBe(true)
  })
  it('refuses days that do not exist and anything that is not a day', () => {
    for (const bad of ['2001-02-29', '2000-02-30', '2000-13-01', '2000-00-10', '2000-1-1', '31/01/2000', '1899-12-31', '2000-01-31T00:00:00Z', '', null, 5, {}, ['2000-01-31']]) {
      expect(birthDateError(bad), JSON.stringify(bad)).toMatch(/real date/)
    }
    expect(birthDateError('2000-02-29')).toBeNull()
  })
})

it('password: 12 to 200 characters, and not only spaces', () => {
  expect(passwordError('x'.repeat(11))).toMatch(/at least 12/)
  expect(passwordError('😀'.repeat(6))).toMatch(/at least 12/)
  expect(passwordError(' '.repeat(20))).toMatch(/at least 12/)
  expect(passwordError(['x'.repeat(12)])).toMatch(/at least 12/)
  expect(passwordError('x'.repeat(12))).toBeNull()
  expect(passwordError('x'.repeat(201))).toMatch(/at most 200/)
})

it('name and email helpers', () => {
  expect(nameError('Áine Ní Bhriain')).toBeNull()
  for (const bad of ['', '  ', 'a\nb', 'x'.repeat(101), 7, null]) expect(nameError(bad)).not.toBeNull()
  expect(cleanEmail('  MiXeD@Test.Invalid ')).toBe('mixed@test.invalid')
  expect(cleanEmail({ equals: 'x' })).toBe('')
})

it('emails escape the name, and links use the configured site', () => {
  const { html } = emails.resetPassword(`<img src=x onerror="alert('1')">&`, 'ab12')
  expect(html).not.toMatch(/<img|"alert|'1'/)
  expect(html).toContain('&#60;img')
  expect(html).toContain('http://localhost:3000/account/reset-password?token=ab12')
})

describe('visitor address', () => {
  const address = (value: string, name = 'x-vercel-forwarded-for') => clientAddress(new Headers({ [name]: value }))
  it('believes no header outside Vercel', () => {
    vi.stubEnv('VERCEL', '')
    expect(address('10.0.0.1')).toBe('unknown')
  })
  it('on Vercel, believes only the header Vercel sets', () => {
    vi.stubEnv('VERCEL', '1')
    expect(address('10.0.0.1')).toBe('10.0.0.1')
    expect(address('10.0.0.1', 'x-forwarded-for')).toBe('unknown')
    expect(address('10.0.0.1', 'forwarded')).toBe('unknown')
    expect(address('not an address')).toBe('unknown')
  })
  it('counts an IPv6 /64 as one visitor, however it is written', () => {
    vi.stubEnv('VERCEL', '1')
    const same = ['2001:db8:1:2::1', '2001:DB8:1:2:ffff:0:0:9', '2001:0db8:0001:0002::']
    expect(new Set(same.map((ip) => address(ip)))).toEqual(new Set(['2001:db8:1:2']))
    expect(address('2001:db8:1:3::1')).not.toBe('2001:db8:1:2')
    expect(address('2001:db8::1')).toBe('2001:db8:0:0')
    expect(address('::ffff:10.0.0.1')).toBe('::ffff:10.0.0.1')
  })
})

it('F3: a phone number has 7 to 15 digits, a leading 00 apart, and nothing but digits, spaces and + ( ) - .', () => {
  for (const good of [null, undefined, '', '1234567', '+353 (0)1 234-5678', '01.234.5678', '+123456789012345', '00123456789012345']) expect(phoneError(good), String(good)).toBeNull()
  for (const bad of ['call me maybe', '12', '123456', '1234567890123456', '+353 1 234 5678 ext 2', '১২৩৪৫৬৭', '()', ' ', 5, ['1234567'], `1234567${' '.repeat(40)}`]) expect(phoneError(bad), String(bad)).toMatch(/7 to 15 digits/)
})
