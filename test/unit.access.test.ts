import type { PayloadRequest } from 'payload'
import { describe, expect, it } from 'vitest'
import { adminOnly, adminOrSelf, denyAll, hasRole } from '../src/access'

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
})
