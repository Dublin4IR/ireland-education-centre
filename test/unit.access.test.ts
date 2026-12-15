import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'
import { adminOnly, adminOrSelf, denyAll, hasRole, isStaff, verifiedStaffField } from '../src/access'

const req = (user: unknown) => ({ req: { user } as PayloadRequest })

describe('access helpers', () => {
  it('denyAll refuses everyone', () => {
    expect(denyAll(req({ collection: 'users', role: 'admin' }))).toBe(false)
  })
  it('hasRole needs a staff user with that role', () => {
    expect(hasRole({ collection: 'users', role: 'admin' }, 'admin')).toBe(true)
    expect(hasRole({ collection: 'users', role: 'sales' }, 'admin')).toBe(false)
    expect(hasRole({ collection: 'accounts', role: 'admin' }, 'admin')).toBe(false) // a student row can't claim a staff role
    expect(hasRole(null, 'admin')).toBe(false)
  })
  it('adminOnly', () => {
    expect(adminOnly(req({ collection: 'users', role: 'admin' }))).toBe(true)
    expect(adminOnly(req({ collection: 'users', role: 'editor' }))).toBe(false)
    expect(adminOnly(req(null))).toBe(false)
  })
  it('adminOrSelf: admin sees all, other staff see their own row, others nothing', () => {
    expect(adminOrSelf(req({ collection: 'users', role: 'admin', id: 'a' }))).toBe(true)
    expect(adminOrSelf(req({ collection: 'users', role: 'sales', id: 's' }))).toEqual({ id: { equals: 's' } })
    expect(adminOrSelf(req({ collection: 'accounts', id: 'x' }))).toBe(false)
    expect(adminOrSelf(req(null))).toBe(false)
  })
  it('a deactivated person has no rights, whatever their role', () => {
    const gone = { collection: 'users', role: 'admin' as const, id: 'a', deactivatedAt: '2026-01-01T00:00:00.000Z' }
    expect(isStaff(gone)).toBe(false)
    expect(adminOnly(req(gone))).toBe(false)
    expect(adminOrSelf(req(gone))).toBe(false)
  })
  it('verifiedStaffField needs staff with 2-step passed', () => {
    expect(verifiedStaffField(req({ collection: 'users', _strategy: 'totp' }))).toBe(true)
    expect(verifiedStaffField(req({ collection: 'users', _strategy: 'local-jwt' }))).toBe(false)
    expect(verifiedStaffField(req({ collection: 'accounts', _strategy: 'totp' }))).toBe(false)
    expect(verifiedStaffField(req(null))).toBe(false)
  })
})
