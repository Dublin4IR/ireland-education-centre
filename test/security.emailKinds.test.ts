import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { api, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { emailService, realEmail } from './emailService.helpers'
import { newStaff, payloadInstance } from './helpers'
import { newSlot, students } from './portal.helpers'
import { ip, signupBody, tokenOf } from './leads.helpers'
import { newsToken, type Ids } from '../src/email/kinds'
import { mail } from '../src/email/mail'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let s: Awaited<ReturnType<typeof emailService>>
let adviser: string
let email: string
beforeAll(async () => {
  payload = await payloadInstance(); payload.logger.level = 'silent'; s = await emailService(payload)
  adviser = (await newStaff(payload, 'adviser')).id; email = realEmail(); await payload.update({ collection: 'users', id: adviser, data: { email } })
})
afterAll(async () => { s.stop(); await s.q('DELETE FROM consultation_slots WHERE adviser_id = $1', [adviser]); await payload.destroy() })
beforeEach(async () => { vi.restoreAllMocks(); waiting.length = 0; await s.reset() })
const student = async (name = 'Test Student') => { const [who] = await students(payload, 1); const to = realEmail(); await s.q('UPDATE accounts SET email = $2, name = $3 WHERE id = $1', [who.id, to, name]); return { ...who, email: to } }

it('whoever may not touch a booking or a status also sets off no email', async () => {
  const [mine, other] = [await student(), await student()]; const slot = await newSlot(payload, adviser, undefined, mine.id)
  for (const role of ['editor', 'sales', 'builder'] as const) {
    const b = await staffBrowser(payload, role)
    for (const [path, body] of [['withdraw', { slot }], ['cancel-for', { slot, student: mine.id }], ['book-for', { slot, student: other.id }], ['reassign', { slot, adviser }]] as const) {
      expect((await b.send('POST', `/consultation-slots/${path}`, body)).status, `${role} ${path}`).toBe(403)
    }
  }
  expect((await other.post('/consultation-slots/cancel', { slot })).status).toBe(409)
  for (const path of ['withdraw', 'cancel-for', 'reassign']) expect((await mine.post(`/consultation-slots/${path}`, { slot, student: mine.id, adviser })).status, path).toBe(403)
  expect((await api('POST', '/consultation-slots/cancel', { slot })).status).toBe(401)
  await s.settle(); expect(s.got).toEqual([]); expect(await s.waits()).toEqual([])
})
it('nobody reads or starts the waiting emails through the API', async () => {
  s.mode = 'down'; const who = await student(); await mail(payload, 'alreadyRegistered', { id: who.id }); expect(await s.waits()).toHaveLength(1); s.got.length = 0
  for (const role of ['admin', 'adviser', 'editor', 'sales', 'builder'] as const) {
    const b = await staffBrowser(payload, role)
    for (const [method, path] of [['GET', '/payload-jobs'], ['GET', '/payload-jobs/run'], ['POST', '/jobs/send-email']]) expect((await b.fetch(method, path)).status, `${role} ${path}`).toBeGreaterThanOrEqual(400)
  }
  expect(s.got).toEqual([]); expect(await s.waits()).toHaveLength(1)
})
it('an email never goes to somebody else than the ids say: another student, another Adviser, or one who was switched off', async () => {
  const [mine, other] = [await student(), await student()]; const time = await newSlot(payload, adviser, undefined, mine.id); const stranger = (await newStaff(payload, 'adviser')).id
  const wrong: Ids[] = [{ time, student: other.id }, { time, adviser: stranger }]
  for (const ids of wrong) for (const kind of ['slotBooked', 'consultationChanged', 'bookingCancelled'] as const) expect(await mail(payload, kind, ids)).toBe('lost')
  await s.q(`BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = now() WHERE id = '${adviser}'; COMMIT`)
  expect(await mail(payload, 'slotBooked', { time, adviser })).toBe('lost'); expect(s.got).toEqual([]); expect(await s.waits()).toEqual([])
  await s.q(`BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users SET deactivated_at = NULL WHERE id = '${adviser}'; COMMIT`)
  expect(await mail(payload, 'slotBooked', { time, adviser })).toBe('sent'); expect(s.got.map((g) => g.to)).toEqual([[email]])
})
it('a hostile name stays text, and a hostile id is only an id', async () => {
  const who = await student('<img src=x onerror=alert(1)>'); const time = await newSlot(payload, adviser, undefined, who.id)
  expect(await mail(payload, 'slotBooked', { time, student: who.id })).toBe('sent'); expect(s.got[0].html).not.toContain('<img')
  const error = vi.spyOn(payload.logger, 'error')
  expect(await mail(payload, 'somethingChanged', { id: "' OR 1=1 --", status: 'x' })).toBe('waiting') // refused by the database: tried again, and nobody gets it
  expect(s.got).toHaveLength(1); expect(JSON.stringify(error.mock.calls)).not.toContain('OR 1=1')
})
it('the link of the news email cannot be made without the secret, and serves one address on one list', async () => {
  const body = signupBody({ email: realEmail(), pillar: '5' }); await api('POST', '/signups/subscribe', body, { ip: ip() }); await s.settle(); const token = tokenOf(s.got[0].html, 'confirm')
  const [{ created_at: at }] = await s.q('SELECT created_at FROM signups WHERE email = $1', [body.email])
  expect(newsToken(payload, body.email, '5', at)).toBe(token)
  const wrong = [newsToken({ ...payload, secret: 'another' } as Payload, body.email, '5', at), newsToken(payload, body.email, '3', at), newsToken(payload, realEmail(), '5', at), newsToken(payload, body.email, '5', new Date(at.getTime() + 1))]
  for (const one of wrong) expect((await api('POST', '/signups/confirm', { token: one })).status).toBe(400)
  expect((await api('POST', '/signups/confirm', { token })).status).toBe(200)
})
