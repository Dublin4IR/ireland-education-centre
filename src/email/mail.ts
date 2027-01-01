import { sql } from '@payloadcms/db-postgres'
import type { Payload, TaskConfig } from 'payload'
import { INVITE_DAYS } from '../companies/emails'
import { KINDS, LATER, type Ids, type Kind } from './kinds'
import { MailRefused, usedToday } from './resend'

export type Sent = 'sent' | 'waiting' | 'lost' | 'off'
// `unsure`: a try got no clear answer, so the email may have arrived. `told`: the log has its line that the service refuses us.
// `over`: a newer one about the same thing was made while this one was being tried.
type Kept = { kind: Kind; ids: Ids; key: string; first: number; tries: number; unsure?: boolean; told?: boolean; over?: boolean }
// `ends`: when the link in it runs out, as it was read for this try. Not in `next`: another try reads it again.
type Result = { is: 'sent' | 'lost' | 'off' } | { is: 'waiting'; next: Kept; at: number; ends?: Date }
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const AT_ONCE = 80 // of the 100 a day: the rest is for people who are waiting for a password, a link or an invite (E4)
const nextDay = (now: number) => new Date(now).setUTCHours(24, 5, 0, 0) // the service counts anew at midnight UTC
class NoService extends Error {}
const isOff = (payload: Payload) => payload.email.name === 'console'

// What the company and Sales read beside an invite: its email may not have arrived (`invite_failed_at`), or no longer that. Only for
// the invite this try has read: a newer link has another end date, and an email from before that link knows nothing about it.
const mark = async (payload: Payload, { kind, ids, first }: Kept, ends: Date | undefined, failed: boolean) => {
  if (kind !== 'invite' || !ends || (failed && first < ends.getTime() - INVITE_DAYS * 24 * HOUR)) return
  await payload.db.drizzle
    .execute(sql`UPDATE company_members SET invite_failed_at = ${failed ? sql`now()` : sql`NULL`} WHERE id = ${ids.id} AND account_id IS NULL AND invite_expires_at = ${ends.toISOString()}`)
    .catch(() => null) // an email never fails on this
}

const attempt = async (payload: Payload, kept: Kept): Promise<Result> => {
  const asked = Date.now() // the day the service answers for: midnight can pass while it does
  let until = kept.first + (kept.unsure ? 23 : 48) * HOUR
  let ends: Date | undefined
  let marked: boolean | undefined
  let error: unknown
  const giveUp = async (kind: string): Promise<Result> => {
    payload.logger.error({ msg: 'an email was given up', kind })
    await mark(payload, kept, ends, true)
    return { is: 'lost' }
  }
  try {
    const found = await KINDS[kept.kind](payload, kept.ids)
    if (!found) return { is: 'lost' } // nothing to say any more
    const { until: linkEnds, failed, ...message } = found as { until?: Date; failed?: boolean; to: string | string[]; subject: string; html: string }
    ends = linkEnds
    marked = failed
    if (ends) until = Math.min(until, ends.getTime())
    if (Date.now() > until) return await giveUp('too late')
    if (isOff(payload) && kept.tries) throw new NoService() // the key was taken out: it goes on waiting
    // Not when it would be over by then. ponytail: asked before each send, so some at the same moment can go a little over the 80; the other 20 have room for that.
    const midnight = nextDay(Date.now())
    if (LATER.includes(kept.kind) && !isOff(payload) && midnight <= until && (await usedToday(payload).catch(() => 0)) + [message.to].flat().length > AT_ONCE) {
      return { is: 'waiting', next: { ...kept, tries: Math.max(1, kept.tries) }, at: midnight, ends } // at least 1: without a key it goes on waiting
    }
    await payload.sendEmail({ ...message, headers: { 'Idempotency-Key': kept.key } })
    if (isOff(payload)) return { is: 'off' }
    if (marked) await mark(payload, kept, ends, false)
    return { is: 'sent' }
  } catch (caught) {
    if (caught instanceof MailRefused && caught.code === 'invalid_idempotent_request') {
      if (marked) await mark(payload, kept, ends, false)
      return { is: 'sent' } // an earlier try did arrive
    }
    error = caught
  }
  const refused = error instanceof MailRefused ? error : null
  const unsure = kept.unsure || !(error instanceof NoService || (refused && refused.status < 500))
  if (unsure) until = Math.min(until, kept.first + 23 * HOUR) // the service knows a key for 24 hours: after that the same email could arrive twice
  const now = Date.now()
  const at = refused && /quota/.test(refused.code) ? nextDay(asked) : now + Math.min(HOUR, 5 * MINUTE * 2 ** kept.tries)
  const kind = refused ? `${refused.status} ${refused.code}` : 'no answer'
  if (refused?.address || at > until) return giveUp(kind)
  // Our key, our domain or our own request is wrong: nobody hears of it unless this says so. Once for each email.
  const refusesUs = Boolean(refused && refused.status < 500 && refused.status !== 429)
  if (refusesUs && !kept.told) payload.logger.error({ msg: 'the email service refuses this site', kind })
  return { is: 'waiting', next: { ...kept, unsure, told: kept.told || refusesUs, tries: kept.tries + 1 }, at, ends }
}

const keep = (payload: Payload, kept: Kept, at: number) => payload.jobs.queue({ task: 'send-email', input: { kept }, waitUntil: new Date(at) })
const same = (kind: Kind, ids: Ids) => sql`task_slug::text = 'send-email' AND input -> 'kept' ->> 'kind' = ${kind} AND input -> 'kept' -> 'ids' = ${JSON.stringify(ids)}::jsonb`
const waits = (kind: Kind, ids: Ids) => sql`${same(kind, ids)} AND processing IS NOT TRUE`
// An older one about the same thing that still waits is replaced: both would say the same.
// Afterwards, not before: of two at the same moment the later statement sees both, and both leave the same one.
const forget = (payload: Payload, kind: Kind, ids: Ids) => payload.db.drizzle.execute(sql`
  DELETE FROM payload_jobs WHERE ${waits(kind, ids)} AND id <> (SELECT id FROM payload_jobs WHERE ${waits(kind, ids)} ORDER BY created_at DESC, id DESC LIMIT 1)`)
// This one is done. An older one that the queue is trying at this moment must not wait again: its run still needs the row, so
// it is marked, in the same statement, and `sendEmailTask` lets it go.
const done = (payload: Payload, kind: Kind, ids: Ids, spare: number | string) => payload.db.drizzle.execute(sql`
  WITH gone AS (DELETE FROM payload_jobs WHERE id = ${spare})
  UPDATE payload_jobs SET input = jsonb_set(input, '{kept,over}', 'true') WHERE ${same(kind, ids)} AND processing`)

export const mail = async (payload: Payload, kind: Kind, ids: Ids): Promise<Sent> => {
  const kept: Kept = { kind, ids, key: crypto.randomUUID(), first: Date.now(), tries: 0 }
  if (isOff(payload)) return (await attempt(payload, kept)).is // an older one goes on waiting for the key
  // Kept before it is sent: if this run is killed, it goes out in 5 minutes with the same key.
  const spare = await keep(payload, { ...kept, tries: 1, unsure: true }, kept.first + 5 * MINUTE).catch(() => null)
  await forget(payload, kind, ids).catch(() => null)
  const result = await attempt(payload, kept)
  if (result.is !== 'waiting') {
    if (spare) await done(payload, kind, ids, spare.id).catch(() => null)
    return result.is
  }
  if (spare) {
    await payload.db.drizzle.execute(sql`UPDATE payload_jobs SET input = ${JSON.stringify({ kept: result.next })}::jsonb, wait_until = ${new Date(result.at).toISOString()} WHERE id = ${spare.id}`).catch(() => null)
    return 'waiting'
  }
  return keep(payload, result.next, result.at).then(() => 'waiting' as const, async () => {
    payload.logger.error({ msg: 'an email was given up', kind: 'could not be kept' })
    await mark(payload, kept, result.ends, true)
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
  handler: async ({ input, job, req: { payload } }) => {
    const kept = input.kept as Kept
    const result = kept.over ? null : await attempt(payload, kept)
    if (result?.is !== 'waiting') return { output: {} }
    // A newer one about the same thing may have come while this one was tried : it still waits, or it is done and has marked this one.
    const { rowCount: over } = await payload.db.drizzle.execute(sql`
      SELECT 1 FROM payload_jobs WHERE (id = ${job.id} AND input -> 'kept' ? 'over') OR (${waits(kept.kind, kept.ids)} AND completed_at IS NULL AND has_error IS NOT TRUE) LIMIT 1`).catch(() => ({ rowCount: 0 }))
    if (!over) await keep(payload, result.next, result.at).catch(async () => {
      payload.logger.error({ msg: 'an email was given up', kind: 'could not be kept' })
      await mark(payload, kept, result.ends, true)
    })
    return { output: {} }
  },
}
