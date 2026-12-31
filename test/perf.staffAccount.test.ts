import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { newEmail } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { statements } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'
import { PASSWORD } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined })) // no emails here

// Budgets in statements sent to the database, BEGIN and COMMIT included. Measured on 28 Dec 2026, before a reset gave a password
// and before colleagues' changes were logged: 20, 15 and 15. Room for one more log row on a reset and two on a colleague's change;
// for one's own, counting the try, giving it back, and a transaction that has to start again because a refused try stays counted.
const RESET = 21
const COLLEAGUE = 17
const OWN = 19
// L6 and L7, measured on 28 Dec 2026 before the change: an unlock 7, making a person 8. Room for clearing the tries of that person
// (one statement, and one to find the person) and for the one log row.
const UNLOCK = 9
const CREATE = 9

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  boss = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())

const measure = async (run: () => Promise<{ status: number; body: { password?: string } }>) => {
  let answer: Awaited<ReturnType<typeof run>> | undefined
  const count = await statements(payload, async () => (answer = await run()))
  expect(answer!.status).toBe(200)
  return { count, body: answer!.body }
}
const logged = async (id: string) => Number((await payload.db.pool.query('SELECT count(*) AS n FROM totp_reset_log WHERE user_id = $1', [id])).rows[0].n)

it(`a 2-step reset with a new password and its two log rows takes at most ${RESET} statements`, async () => {
  const u = await staffBrowser(payload, 'editor')
  const { count, body } = await measure(() => boss.send('POST', `/users/${u.id}/reset-2fa`))
  expect(count).toBeLessThanOrEqual(RESET)
  expect(body.password).toBeTruthy()
  expect(await logged(u.id)).toBe(2)
})

it(`a new password and email for a colleague, with their two log rows, take at most ${COLLEAGUE} statements`, async () => {
  const u = await newStaff(payload, 'editor')
  const { count } = await measure(() => boss.send('PATCH', `/users/${u.id}`, { password: 'another-fake-password-2', email: newEmail() }))
  expect(count).toBeLessThanOrEqual(COLLEAGUE)
  expect(await logged(u.id)).toBe(2)
})

it(`one's own new password, the current one checked, takes at most ${OWN} statements`, async () => {
  const me = await staffBrowser(payload, 'editor')
  expect((await me.send('PATCH', `/users/${me.id}`, { password: 'another-fake-password-2', currentPassword: 'wrong-password-123' })).status).toBe(400)
  const { count } = await measure(() => me.send('PATCH', `/users/${me.id}`, { password: 'another-fake-password-2', currentPassword: PASSWORD }))
  expect(count).toBeLessThanOrEqual(OWN)
})

it(`an unlock that also clears the used up tries takes at most ${UNLOCK} statements`, async () => {
  const u = await newStaff(payload, 'editor')
  const { count } = await measure(() => boss.send('POST', '/users/unlock', { email: u.email }))
  expect(count).toBeLessThanOrEqual(UNLOCK)
})

it(`making a person, with the log row, takes at most ${CREATE} statements`, async () => {
  let made = { status: 0, body: { doc: { id: '' } } }
  const count = await statements(payload, async () => (made = await boss.send('POST', '/users', { name: 'New', role: 'editor', email: newEmail(), password: PASSWORD })))
  expect(made.status).toBe(201)
  expect(count).toBeLessThanOrEqual(CREATE)
  expect(await logged(made.body.doc.id)).toBe(1)
})
