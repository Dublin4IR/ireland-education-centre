import type { Endpoint, PayloadHandler, PayloadRequest } from 'payload'
import { codesOf } from '../accounts/tries'
import { codeWasUsed, countSignIn, TOO_MANY, useCode } from '../db/formRate'
import { givePass, hasPass } from './totpSession'

const refuse = (message: string, init?: ResponseInit) => Response.json({ ok: false, message }, init)
const usedUp = () => refuse('This code has been used already. Please wait for the next code in your app.')
// In place of the add-on's words, which tell people at the sign-in to scan a QR code again, and of Payload's, which end at "locked".
const WRONG = 'This code is not right. Wait for the next code. Check that your phone sets its time by itself (automatic date and time). If it keeps failing, ask an Admin.'
// At the setup the usual cause is another one: the app still shows the entry of before, with codes that belong to nothing now.
const WRONG_AT_SETUP = "This code is not right. Usual cause: your phone's app still has an old IEC entry. Delete it, scan the code on this page, and type the new code. Not that? Wait for the next code, and check that your phone sets its time by itself (automatic date and time). If it keeps failing, ask an Admin."
const LOCKED = 'Locked after 5 wrong codes. Wait 10 minutes, or ask another Admin to press "Force Unlock" on your page. Until then your password will be refused as well.'

// A code as payload-totp reads it: a text of exactly six plain digits. It takes no spaces, wide digits or numbers.
export const codeOf = (body: unknown): string | null => {
  const token = (body as { token?: unknown } | null | undefined)?.token
  return typeof token === 'string' && /^[0-9]{6}$/.test(token) ? token : null
}

// payload-totp takes a code as often as it is sent, for about 90 seconds, and limits wrong ones per person only.
const once =
  (handler: PayloadHandler, isSetup: boolean): PayloadHandler =>
  async (req: PayloadRequest) => {
    const { payload, user } = req
    // Refused by the add-on without looking at the code.
    if (user?.collection !== 'users' || !!user.hasTotp === isSetup) return handler(req)

    const body: unknown = await req.json?.().catch(() => null)
    req.json = async () => body ?? {} // it can be read only once
    // Not at the setup: the secret comes with the code there, so there is nothing to guess.
    const giveBack = isSetup ? null : await countSignIn(req, codesOf(user.id))
    if (!isSetup && !giveBack) return refuse(TOO_MANY, { status: 429, headers: { 'Retry-After': '3600' } })

    // Before the add-on sees it: taking a code clears the person's count of wrong ones.
    const code = codeOf(body)
    if (code && (await codeWasUsed(payload, user.id, code))) return usedUp()

    // With this the add-on writes no cookie of its own, or a refused request could replace the pass of the one that won.
    // It still writes one over an older pass. That has no session id and opens nothing; at worst, when one code is sent
    // twice at once, it replaces the new pass and the person enters the next code.
    const passed = hasPass(user)
    req.user = { ...user, _strategy: 'totp' } as typeof user
    const answer = await handler(req)
    const { ok, message } = (await answer.clone().json()) as { ok?: boolean; message?: string }
    if (message === req.t('totpPlugin:setup:incorrectCode' as never)) return refuse(isSetup ? WRONG_AT_SETUP : WRONG)
    if (message === req.t('error:userLocked')) return refuse(LOCKED)
    if (!ok) return answer

    // After it, not before: the request that recorded the code could still be refused by the lock, and nobody got in.
    // Of two at once the database lets one record it.
    const won = !!code && (await useCode(payload, user.id, code))
    if (won || passed) await givePass(req) // who had a pass keeps one
    if (!won) return usedUp()
    await giveBack?.(payload.db.drizzle)
    return answer
  }

export const guardTotpCodes = (endpoints: Endpoint[]): void => {
  for (const path of ['/verify-totp', '/setup-totp']) {
    const found = endpoints.find((e) => e.path === path && e.method === 'post')
    if (!found) throw new Error(`payload-totp route ${path} not found`)
    found.handler = once(found.handler, path === '/setup-totp')
  }
}
