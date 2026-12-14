import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { newStaff, payloadInstance } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

it('stores staff with UUID ids (D-143) and a lowercased login email', async () => {
  const u = await newStaff(payload, 'editor')
  expect(u.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
  const upper = await payload.create({
    collection: 'users',
    data: { name: 'x', role: 'sales', email: `MiXeD-${u.id}@Test.Invalid`, password: 'not-a-real-password-1' },
  })
  expect(upper.email).toBe(`mixed-${u.id}@test.invalid`)
})

it('password login works against the real database', async () => {
  const u = await newStaff(payload, 'adviser')
  const res = await payload.login({ collection: 'users', data: { email: u.email, password: 'not-a-real-password-1' } })
  expect(res.user?.id).toBe(u.id)
})
