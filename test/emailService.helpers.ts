import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { EmailAdapter, Payload } from 'payload'
import { resend } from '../src/email/resend'
import { settle } from './accounts.helpers'

// A fake email service on this computer, and what the queue holds for it. `used`: how many of the day it says are used, as Resend
// does on the free plan; null: no such line, as on a paid one.
export type Got = { to: string[]; subject: string; html: string; key: string }
export const emailService = async (payload: Payload) => {
  const state = { mode: 'ok' as 'ok' | 'down' | 'quota', used: null as number | null, got: [] as Got[] }
  const server = createServer((req, res) => {
    let body = ''
    req.on('data', (d) => (body += d)).on('end', () => {
      state.got.push({ ...JSON.parse(body), key: req.headers['idempotency-key'] })
      const [status, name] = { ok: [200, ''], down: [500, 'internal_server_error'], quota: [429, 'daily_quota_exceeded'] }[state.mode] as [number, string]
      res.writeHead(status, { 'content-type': 'application/json', ...(state.used === null ? {} : { 'x-resend-daily-quota': String(state.used) }) })
      res.end(JSON.stringify(name ? { statusCode: status, name, message: 'x' } : { id: '1' }))
    })
  })
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok))
  const console_ = { email: payload.email, sendEmail: payload.sendEmail }
  const adapter = (resend({ apiKey: 'fake', from: 'info@mail.example.ie', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, wait: 2_000 }) as EmailAdapter)({ payload })
  const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
  const on = () => void Object.assign(payload, { email: adapter, sendEmail: adapter.sendEmail })
  on()
  return Object.assign(state, {
    q,
    on,
    off: () => void Object.assign(payload, console_), // the key was taken out
    waits: () => q(`SELECT input -> 'kept' ->> 'kind' AS kind, input -> 'kept' -> 'ids' AS ids, input, wait_until FROM payload_jobs WHERE task_slug = 'send-email' ORDER BY 1, 2`),
    // The service works again and the queue runs: who gets an email now.
    later: async () => {
      Object.assign(state, { mode: 'ok', got: [] })
      await q(`UPDATE payload_jobs SET wait_until = now() - interval '1 minute' WHERE task_slug = 'send-email'`)
      await payload.jobs.run()
      return state.got.map((g) => [g.to.join(), g.subject]).sort()
    },
    reset: async () => { on(); Object.assign(state, { mode: 'ok', used: null, got: [] }); await q('DELETE FROM payload_jobs'); await q('DELETE FROM form_rate') },
    stop: () => { server.closeAllConnections(); server.close() },
    settle,
  })
}
// Not newEmail(): the adapter sends nothing to @test.invalid (E7).
export const realEmail = () => `t-${crypto.randomUUID()}@mail.example.ie`
