import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { newEmail } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { payloadInstance } from './helpers'
import { anyAddress, signIn, wrong } from './signIn.helpers'
import { logged, NEW } from './staffAccount.helpers'
import { enrolled } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  boss = await staffBrowser(payload, 'admin')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})

it('a new password that was refused leaves nothing to a later save in the same request', async () => {
  const [p, ip] = [await enrolled(payload), anyAddress()]
  await wrong({ slug: 'users', email: p.email }, 10, { ip })
  const { errors, data } = await boss.graphql(`mutation {
    a: updateUser(id: "${p.id}", data: { password: "${NEW}", email: "${boss.email}" }) { id }
    b: updateUser(id: "${p.id}", data: { name: "Another name" }) { id }
  }`)
  expect([errors?.length, !!data?.a, !!data?.b]).toEqual([1, false, true])
  expect((await signIn({ slug: 'users', email: p.email }, undefined, { ip })).status).toBe(429)
})

it('making a person is logged also when the answer is cut down to one field', async () => {
  const email = newEmail()
  const { status } = await boss.send('POST', '/users?select[name]=true', { name: 'New', role: 'editor', email, password: NEW })
  expect(status).toBe(201)
  const [{ id }] = (await payload.db.pool.query('SELECT id FROM users WHERE email = $1', [email])).rows
  expect(await logged(payload, id)).toEqual([{ by: boss.id, action: 'created' }])
})
