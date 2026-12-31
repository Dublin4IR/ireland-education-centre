import { sql } from '@payloadcms/db-postgres'
import type { EmailAdapter, Payload } from 'payload'

const MADE_UP = /[@.](example\.(com|org|net)|test|invalid|example)$/i

export class MailRefused extends Error {
  // `address`: this one address is wrong. Everything else is our side, and the email waits.
  constructor(readonly status: number, readonly code: string, readonly address = false) { super(`email refused: ${status} ${code}`) }
}

// How many of the 100 a day are used, as the service itself says on its free plan. Kept in `form_rate`, one row for a UTC day (the
// daily clean-up takes it away), so that every email counts, whoever sends it. The keys are no hashes, so no form has them.
const dayOf = (now: number) => new Date(new Date(now).setUTCHours(0, 0, 0, 0)).toISOString()
const noteUsed = async (payload: Payload, day: string, used: number) => {
  // The highest number stays: answers come in any order. `told` goes in once a day, so one line a day, also when several come at once.
  const { rowCount } = await payload.db.drizzle.execute(sql`
    WITH told AS (INSERT INTO form_rate (key_hash, hour, count) SELECT 'emails today: told', ${day}::timestamptz, 1 WHERE ${used}::int >= 70 ON CONFLICT DO NOTHING RETURNING 1),
    n AS (INSERT INTO form_rate (key_hash, hour, count) VALUES ('emails today', ${day}, ${used}) ON CONFLICT (key_hash, hour) DO UPDATE SET count = greatest(form_rate.count, excluded.count))
    SELECT 1 FROM told`)
  if (rowCount) payload.logger.error({ msg: 'most emails of today are used', kind: '70 of 100' })
}
export const usedToday = async (payload: Payload): Promise<number> =>
  (await payload.db.drizzle.execute<{ count: number }>(sql`SELECT count FROM form_rate WHERE key_hash = 'emails today' AND hour = ${dayOf(Date.now())}`)).rows[0]?.count ?? 0

// Resend's REST API. Our own few lines: Payload's adapter has no time limit and no way to send an Idempotency-Key.
export const resend = ({ apiKey, from, replyTo, url = 'https://api.resend.com/emails', wait = 10_000 }: { apiKey: string; from: string; replyTo?: string; url?: string; wait?: number }): EmailAdapter => ({ payload }) => ({
  name: 'resend', defaultFromAddress: from, defaultFromName: 'Ireland Education Centre',
  sendEmail: async ({ to: all, subject, html, headers }) => {
    // Reserved names (RFC 2606): nobody has such a mailbox, and too many emails that come back pause the account.
    const to = [all].flat().map((one) => (typeof one === 'string' ? one : (one?.address ?? ''))).filter((one) => one && !MADE_UP.test(one))
    if (!to.length) throw new MailRefused(422, 'made_up_address', true)
    const key = (headers as Record<string, string> | undefined)?.['Idempotency-Key']
    const day = dayOf(Date.now()) // before the question: an answer from just before midnight must not fill the new day
    const res = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(wait),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
      body: JSON.stringify({ from: `Ireland Education Centre <${from}>`, to, subject, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
    })
    const { name, message } = (res.ok ? {} : ((await res.json().catch(() => null)) ?? {})) as { name?: string; message?: string }
    const used = Number(res.headers.get('x-resend-daily-quota')) || (name === 'daily_quota_exceeded' ? 100 : 0)
    if (used) await noteUsed(payload, day, used).catch(() => null) // the email is what counts, not the number
    if (!res.ok) {
      // 400 and 422 can be a pasted key, our sender or the address. Only when the words name `to` is it the address (resend.com/docs/api-reference/errors).
      throw new MailRefused(res.status, name ?? 'unknown', res.status < 500 && /`to`/.test(message ?? ''))
    }
  },
})

// Without a key nothing is sent. Payload's own stand-in writes the address and the subject into the log, this one does not.
// It keeps the name 'console': `isOff` in mail.ts and `deleteUnusedAccounts` know a site without a service by it.
export const noService: EmailAdapter = ({ payload }) => ({
  name: 'console', defaultFromAddress: '', defaultFromName: '',
  sendEmail: async () => payload.logger.info('an email was not sent: this site has no email service'),
})
