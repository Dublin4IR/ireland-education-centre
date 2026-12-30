import { sql } from '@payloadcms/db-postgres'
import type { Payload, TaskConfig } from 'payload'
import { KINDS, type Ids, type Kind } from './kinds'
import { MailRefused } from './resend'

export type Sent = 'sent' | 'waiting' | 'lost' | 'off'
// `unsure`: a try got no clear answer, so the email may have arrived.
type Kept = { kind: Kind; ids: Ids; key: string; first: number; tries: number; unsure?: boolean }
type Result = { is: 'sent' | 'lost' | 'off' } | { is: 'waiting'; next: Kept; at: number }
const MINUTE = 60_000
const HOUR = 60 * MINUTE
class NoService extends Error {}
const isOff = (payload: Payload) => payload.email.name === 'console'

const attempt = async (payload: Payload, kept: Kept): Promise<Result> => {
  let until = kept.first + 48 * HOUR
  let error: unknown
  try {
    const found = await KINDS[kept.kind](payload, kept.ids)
    if (!found) return { is: 'lost' } // nothing to say any more
    const { until: ends, ...message } = found as { until?: Date; to: string; subject: string; html: string }
    if (ends) until = Math.min(until, ends.getTime())
    if (isOff(payload) && kept.tries) throw new NoService() // the key was taken out: it goes on waiting
    await payload.sendEmail({ ...message, headers: { 'Idempotency-Key': kept.key } })
    return { is: isOff(payload) ? 'off' : 'sent' }
  } catch (caught) {
    if (caught instanceof MailRefused && caught.code === 'invalid_idempotent_request') return { is: 'sent' } // an earlier try did arrive
    error = caught
  }
  const refused = error instanceof MailRefused ? error : null
  const unsure = kept.unsure || !(error instanceof NoService || (refused && refused.status < 500))
  if (unsure) until = Math.min(until, kept.first + 23 * HOUR) // the service knows a key for 24 hours: after that the same email could arrive twice
  const now = Date.now()
  const at = refused && /quota/.test(refused.code) ? new Date(now).setUTCHours(24, 5, 0, 0) : now + Math.min(HOUR, 5 * MINUTE * 2 ** kept.tries)
  const kind = refused ? `${refused.status} ${refused.code}` : 'no answer'
  if (refused?.address || at > until) {
    payload.logger.error({ msg: 'an email was given up', kind })
    return { is: 'lost' }
  }
  // Our key, our domain or our own request is wrong: nobody hears of it unless this says so. Once for each email.
  if (refused && !kept.tries && refused.status < 500 && refused.status !== 429) payload.logger.error({ msg: 'the email service refuses this site', kind })
  return { is: 'waiting', next: { ...kept, unsure, tries: kept.tries + 1 }, at }
}

const keep = (payload: Payload, kept: Kept, at: number) => payload.jobs.queue({ task: 'send-email', input: { kept }, waitUntil: new Date(at) })
const same = (kind: Kind, ids: Ids) => sql`task_slug::text = 'send-email' AND processing IS NOT TRUE AND input -> 'kept' ->> 'kind' = ${kind} AND input -> 'kept' -> 'ids' = ${JSON.stringify(ids)}::jsonb`
// An older one about the same thing that still waits is replaced: both would say the same.
// Afterwards, not before: of two at the same moment the later statement sees both, and both leave the same one.
const forget = (payload: Payload, kind: Kind, ids: Ids) => payload.db.drizzle.execute(sql`
  DELETE FROM payload_jobs WHERE ${same(kind, ids)} AND id <> (SELECT id FROM payload_jobs WHERE ${same(kind, ids)} ORDER BY created_at DESC, id DESC LIMIT 1)`)

export const mail = async (payload: Payload, kind: Kind, ids: Ids): Promise<Sent> => {
  const kept: Kept = { kind, ids, key: crypto.randomUUID(), first: Date.now(), tries: 0 }
  if (isOff(payload)) return (await attempt(payload, kept)).is // an older one goes on waiting for the key
  // Kept before it is sent: if this run is killed, it goes out in 5 minutes with the same key.
  const spare = await keep(payload, { ...kept, tries: 1, unsure: true }, kept.first + 5 * MINUTE).catch(() => null)
  await forget(payload, kind, ids).catch(() => null)
  const result = await attempt(payload, kept)
  if (result.is !== 'waiting') {
    if (spare) await payload.db.drizzle.execute(sql`DELETE FROM payload_jobs WHERE id = ${spare.id}`).catch(() => null)
    return result.is
  }
  if (spare) {
    await payload.db.drizzle.execute(sql`UPDATE payload_jobs SET input = ${JSON.stringify({ kept: result.next })}::jsonb, wait_until = ${new Date(result.at).toISOString()} WHERE id = ${spare.id}`).catch(() => null)
    return 'waiting'
  }
  return keep(payload, result.next, result.at).then(() => 'waiting' as const, () => {
    payload.logger.error({ msg: 'an email was given up', kind: 'could not be kept' })
    return 'lost' as const
  })
}

// For an email whose row is gone, so it cannot be read again later: three tries within the same minute, then one line.
export const mailNow = async (payload: Payload, message: { to: string; subject: string; html: string }, pauses = [0, 2_000, 10_000]): Promise<void> => {
  const headers = { 'Idempotency-Key': crypto.randomUUID() }
  let error: unknown
  for (const pause of pauses) {
    await new Promise((ok) => setTimeout(ok, pause))
    try {
      return void (await payload.sendEmail({ ...message, headers }))
    } catch (caught) {
      error = caught
      if (caught instanceof MailRefused && caught.address) break
    }
  }
  payload.logger.error({ msg: 'an email was given up', kind: error instanceof MailRefused ? `${error.status} ${error.code}` : 'no answer' })
}

export const sendEmailTask: TaskConfig<'send-email'> = {
  slug: 'send-email', retries: 0, inputSchema: [{ name: 'kept', type: 'json', required: true }],
  handler: async ({ input, req: { payload } }) => {
    const kept = input.kept as Kept
    const result = await attempt(payload, kept)
    if (result.is !== 'waiting') return { output: {} }
    // A newer one about the same thing may have come while this one was tried: that one goes on, not both.
    const { rowCount: newer } = await payload.db.drizzle.execute(sql`SELECT 1 FROM payload_jobs WHERE ${same(kept.kind, kept.ids)} LIMIT 1`).catch(() => ({ rowCount: 0 }))
    if (!newer) await keep(payload, result.next, result.at).catch(() => payload.logger.error({ msg: 'an email was given up', kind: 'could not be kept' }))
    return { output: {} }
  },
}
