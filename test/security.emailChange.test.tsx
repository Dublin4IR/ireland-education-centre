import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { htmlOf, openWindow } from './accountPages.helpers'
import { fakeMail, newAccount, newEmail, PASSWORD, settle, tokenIn, waiting } from './accounts.helpers'
import { atOnce } from './connections.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { compared, during, hashes, person, post, signIn, statuses, watchHash, WRONG } from './signIn.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Moving an account to another email address: the link needs the password of the account that asked (A7), and a sign-up that
// nobody confirmed does not stand in the way (A8).

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  watchHash(undefined)
  mail.length = waiting.length = hashes.length = 0
  await q('DELETE FROM form_rate')
})

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const OTHER = 'another-fake-password-2'
const account = async (id: string) => (await q('SELECT email, _verified, pending_email, pending_email_token_hash FROM accounts WHERE id = $1', [id]))[0]
const at = (email: string) => q('SELECT id, _verified FROM accounts WHERE email = $1', [email])
const move = (token: string, password: unknown = PASSWORD) => post('/accounts/confirm-email-change', { token, password })

// A signed-in student who asked to move to `next`, and the link sent there.
const mover = async (next = newEmail()) => {
  const p = await person(payload, 'accounts')
  const browser = new Browser()
  await browser.send('POST', '/accounts/login', { email: p.email, password: PASSWORD })
  const ask = async (email: string) => {
    mail.length = 0
    expect((await browser.send('POST', '/accounts/change-email', { email, currentPassword: PASSWORD })).status).toBe(200)
    await settle()
    return mail.find((m) => m.to === email)
  }
  return { ...p, browser, next, ask, token: tokenIn(await ask(next)) }
}
// Somebody signed up with this address and never confirmed it.
const squatter = async (email: string) => {
  expect((await post('/accounts/sign-up', { name: 'Squatter', email, dateOfBirth: '2000-01-31', password: OTHER, privacyNotice: true })).status).toBe(200)
  await settle()
  const [{ id, token }] = await q('SELECT id, _verificationtoken AS token FROM accounts WHERE email = $1', [email])
  // The answers of a row that goes away meanwhile are not all in openapi.json, so they are not checked against it.
  return { id: id as string, confirm: () => post('/accounts/confirm', { token, password: OTHER }, { documented: false }) }
}

describe('A7 the link needs the password of the account that asked', () => {
  it('missing, wrong or odd: 400 on the password, nothing moves, no mail, and the link still works after', async () => {
    const m = await mover()
    const before = await account(m.id)
    mail.length = 0
    // `undefined` is left out of the JSON: the request as it was before this rule.
    for (const password of [undefined, null, '', ' ', WRONG, `${PASSWORD} `, 12345, true, { like: '%' }, [PASSWORD], 'x'.repeat(1_000_000), 'a\u0000b']) {
      const label = String(JSON.stringify(password)).slice(0, 40)
      const res = await post('/accounts/confirm-email-change', { token: m.token, password })
      expect(res.status, label).toBe(400)
      expect(res.json.errors[0].data?.errors, label).toEqual([{ path: 'password', message: expect.any(String) }])
      expect(res.text, label).not.toContain(m.email)
      expect(await account(m.id), label).toEqual(before)
    }
    await settle()
    expect(mail).toEqual([])
    expect((await move(m.token)).status).toBe(200)
    expect(await account(m.id)).toEqual({ email: m.next, _verified: true, pending_email: null, pending_email_token_hash: null })
    await settle()
    expect(mail.map((x) => [x.to, x.subject])).toEqual([[m.email, 'Your email address was changed']])
    expect((await move(m.token)).status, 'a second time').toBe(400)
  })

  it('the password of whoever opened the link does not count, signed in or not', async () => {
    const m = await mover()
    const owner = await newAccount(payload, { password: OTHER }) // the owner of the mailbox, with an account of their own
    const browser = new Browser()
    await browser.send('POST', '/accounts/login', { email: owner.email, password: OTHER })
    expect((await post('/accounts/confirm-email-change', { token: m.token, password: OTHER }, { browser })).status).toBe(400)
    expect((await account(m.id)).email).toBe(m.email)
  })

  it('guesses count towards the lock of that account; the link outlives the lock', async () => {
    const m = await mover()
    hashes.length = 0
    expect(statuses(await Promise.all(Array.from({ length: 60 }, () => move(m.token, WRONG))))).toEqual({ 400: 60 }) // never 429: A4
    expect(compared(m), 'compared').toBeGreaterThan(0)
    expect(compared(m), 'compared').toBeLessThanOrEqual(20)
    const locked = await move(m.token)
    expect([locked.status, locked.json.errors[0].data?.errors[0].path], 'the right password while locked').toEqual([400, 'password'])
    expect((await signIn(m)).status).toBe(401)
    await q(`UPDATE accounts SET lock_until = now() - interval '1 second' WHERE id = $1`, [m.id])
    expect((await move(m.token)).status).toBe(200)
  })

  it('used twice at the same moment with the right password, it works once', async () => {
    const m = await mover()
    mail.length = 0
    expect(statuses(await Promise.all([move(m.token), move(m.token), move(m.token)]))).toEqual({ 200: 1, 400: 2 })
    await settle()
    expect(mail.map((x) => x.to)).toEqual([m.email])
  })

  it('a password reset that lands while the password is checked stops the move', { timeout: 20_000 }, async () => {
    const m = await mover()
    const token = await payload.forgotPassword({ collection: 'accounts', data: { email: m.email }, disableEmail: true })
    const race = during(m.salt, async () => expect((await post('/accounts/reset-password', { token, password: OTHER })).status).toBe(200))
    const { status } = await post('/accounts/confirm-email-change', { token: m.token, password: PASSWORD }, { documented: false })
    expect(race.ran, 'the password was checked').toBe(true)
    expect([400, 409]).toContain(status)
    expect(await account(m.id)).toMatchObject({ email: m.email, pending_email: null })
  })

  it('works with one database connection left', { timeout: 30_000 }, async () => {
    const all = [await mover(), await mover(), await mover(), await mover()]
    for (const m of all) await squatter(m.next)
    expect(await atOnce(payload, all.map((m) => () => move(m.token)), 1)).toEqual({ outcome: 'finishes', answers: { 200: 4 }, visitor: 200 })
  })

  it('the page asks for it, says whose it is, and shows a wrong one at the field', async () => {
    const m = await mover()
    const html = await htmlOf(new Browser(), `/account/confirm-email-change?token=${m.token}`)
    // Said in a sentence of its own, not only by the word "Password" at the field.
    const said = html.replace(/<label[^]*?<\/label>/g, '').replace(/<(button|noscript)[^]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ')
    expect(said).toMatch(/password[^.]*\b(account|address|asked)\b|\b(account|address|asked)\b[^.]*password/i)
    expect(await htmlOf(new Browser(), '/account/confirm-email-change')).not.toContain('name="password"') // without a link there is no form

    const w = await openWindow()
    try {
      await w.open(new Browser(), `/account/confirm-email-change?token=${m.token}`)
      const field = w.$<HTMLInputElement>('[name=password]')
      expect([field.type, field.required, field.getAttribute('autocomplete')]).toEqual(['password', true, 'current-password'])
      w.fill({ password: WRONG })
      w.press('Confirm')
      await vi.waitFor(() => expect(w.$('[name=password]').getAttribute('aria-invalid')).toBe('true'), 10_000)
      expect((await account(m.id)).email).toBe(m.email)
      w.fill({ password: PASSWORD })
      w.press('Confirm')
      await w.says('Your email address was changed')
      expect((await account(m.id)).email).toBe(m.next)
    } finally {
      await w.close()
    }
  })
})

describe('A8 a sign-up that nobody confirmed does not block the move', () => {
  it('there before the move was asked for: the link is sent, and the sign-up goes only with the move', async () => {
    const next = newEmail()
    const s = await squatter(next)
    await signIn({ slug: 'accounts', email: next }, WRONG) // leaves a row in the sign-in log
    const bystander = await squatter(newEmail())
    const m = await mover(next) // throws when the mail has no link
    expect(await at(next), 'only asked for').toEqual([{ id: s.id, _verified: false }])
    expect((await move(m.token, WRONG)).status).toBe(400)
    expect(await at(next), 'after a wrong password').toEqual([{ id: s.id, _verified: false }])
    expect((await move(m.token)).status).toBe(200)
    expect(await at(next)).toEqual([{ id: m.id, _verified: true }])
    expect(await account(s.id)).toBeUndefined()
    expect(await q('SELECT 1 FROM signin_log WHERE account_id = $1', [s.id])).toEqual([])
    expect(await account(bystander.id), 'another sign-up').toBeDefined()
    expect((await signIn({ slug: 'accounts', email: next })).status).toBe(200)
    expect((await s.confirm()).status).toBe(400)
  })

  it('made after the link was sent, the same', async () => {
    const m = await mover()
    const s = await squatter(m.next)
    expect((await move(m.token)).status).toBe(200)
    expect(await at(m.next)).toEqual([{ id: m.id, _verified: true }])
    expect(await account(s.id)).toBeUndefined()
  })

  it('an expired link removes nobody', async () => {
    const m = await mover()
    const s = await squatter(m.next)
    await q(`UPDATE accounts SET pending_email_expires_at = now() - interval '1 second' WHERE id = $1`, [m.id])
    expect((await move(m.token)).status).toBe(400)
    expect(await at(m.next)).toEqual([{ id: s.id, _verified: false }])
  })

  it('when the move itself fails, the sign-up is still there', async () => {
    const m = await mover()
    const s = await squatter(m.next)
    await q(`CREATE FUNCTION test_no_move() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no'; END $$`)
    await q(`CREATE TRIGGER no_move BEFORE UPDATE ON accounts FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email) EXECUTE FUNCTION test_no_move()`)
    try {
      expect((await move(m.token)).status).toBe(500)
    } finally {
      await q('DROP TRIGGER no_move ON accounts')
      await q('DROP FUNCTION test_no_move()')
    }
    expect(await at(m.next)).toEqual([{ id: s.id, _verified: false }])
    expect((await account(m.id)).email).toBe(m.email)
  })

  it('confirmed while the password of the move is checked, the address is theirs', { timeout: 20_000 }, async () => {
    const m = await mover()
    const s = await squatter(m.next)
    const race = during(m.salt, async () => expect((await s.confirm()).status).toBe(200))
    expect((await move(m.token)).status).toBe(400)
    expect(race.ran, 'the password was checked').toBe(true)
    expect(await at(m.next)).toEqual([{ id: s.id, _verified: true }])
    expect((await account(m.id)).email).toBe(m.email)
  })

  it('confirmed at the same moment as the move: exactly one of the two gets the address', async () => {
    for (let i = 0; i < 8; i++) {
      const m = await mover()
      const s = await squatter(m.next)
      const calls = [() => move(m.token), s.confirm]
      const answers = await Promise.all((i % 2 ? calls.reverse() : calls).map((run) => run()))
      const [moved, confirmed] = i % 2 ? answers.reverse() : answers
      expect([moved.status, confirmed.status].filter((n) => n === 200), `${moved.status} ${confirmed.status}`).toHaveLength(1)
      expect([moved.status, confirmed.status].filter((n) => n >= 500)).toEqual([])
      const winner = moved.status === 200 ? m.id : s.id
      expect(await at(m.next)).toEqual([{ id: winner, _verified: true }])
      expect((await account(m.id)).email).toBe(winner === m.id ? m.next : m.email)
    }
  })

  it('two people moving to one address at the same moment: one gets it, the other keeps the old one', async () => {
    for (let i = 0; i < 4; i++) {
      const next = newEmail()
      const [a, b] = [await mover(next), await mover(next)]
      if (i % 2) await squatter(next)
      const [first, second] = await Promise.all([move(a.token), move(b.token)])
      expect([first.status, second.status].sort()).toEqual([200, 400])
      const [winner, loser] = first.status === 200 ? [a, b] : [b, a]
      expect(await at(next)).toEqual([{ id: winner.id, _verified: true }])
      expect(await account(loser.id)).toMatchObject({ email: loser.email, _verified: true })
      expect((await signIn(loser)).status).toBe(200)
    }
  })

  it('asking says the same whether the address is free, waiting or taken; only a confirmed account is told', async () => {
    const [free, waits, taken] = [newEmail(), newEmail(), (await newAccount(payload)).email]
    await squatter(waits)
    const m = await mover()
    const answers = []
    for (const email of [free, waits, taken]) {
      mail.length = 0
      const { status, body } = await m.browser.send('POST', '/accounts/change-email', { email, currentPassword: PASSWORD })
      await settle()
      answers.push({ status, body, subject: mail.find((x) => x.to === email)?.subject })
    }
    expect(answers[1]).toEqual(answers[0])
    expect(answers[0].subject).toBe('Confirm your new email address')
    expect(answers[2]).toEqual({ ...answers[0], subject: 'You already have an account' })
    expect((await account(m.id)).pending_email).toBe(taken)
  })
})
