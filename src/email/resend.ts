import type { EmailAdapter } from 'payload'

const MADE_UP = /[@.](example\.(com|org|net)|test|invalid|example)$/i

export class MailRefused extends Error {
  // `address`: this one address is wrong. Everything else is our side, and the email waits.
  constructor(readonly status: number, readonly code: string, readonly address = false) { super(`email refused: ${status} ${code}`) }
}
// Resend's REST API. Our own few lines: Payload's adapter has no time limit and no way to send an Idempotency-Key.
export const resend = ({ apiKey, from, replyTo, url = 'https://api.resend.com/emails', wait = 10_000 }: { apiKey: string; from: string; replyTo?: string; url?: string; wait?: number }): EmailAdapter => () => ({
  name: 'resend', defaultFromAddress: from, defaultFromName: 'Ireland Education Centre',
  sendEmail: async ({ to: all, subject, html, headers }) => {
    // Reserved names (RFC 2606): nobody has such a mailbox, and too many emails that come back pause the account.
    const to = [all].flat().map((one) => (typeof one === 'string' ? one : (one?.address ?? ''))).filter((one) => one && !MADE_UP.test(one))
    if (!to.length) throw new MailRefused(422, 'made_up_address', true)
    const key = (headers as Record<string, string> | undefined)?.['Idempotency-Key']
    const res = await fetch(url, {
      method: 'POST', signal: AbortSignal.timeout(wait),
      headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
      body: JSON.stringify({ from: `Ireland Education Centre <${from}>`, to, subject, html, ...(replyTo ? { reply_to: replyTo } : {}) }),
    })
    if (!res.ok) {
      const { name, message } = ((await res.json().catch(() => null)) ?? {}) as { name?: string; message?: string }
      // 400 and 422 can be a pasted key, our sender or the address. Only when the words name `to` is it the address (resend.com/docs/api-reference/errors).
      throw new MailRefused(res.status, name ?? 'unknown', res.status < 500 && /`to`/.test(message ?? ''))
    }
    return { used: Number(res.headers.get('x-resend-daily-quota')) || undefined }
  },
})
