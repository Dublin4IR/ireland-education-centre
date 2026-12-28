import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMail, newAccount, newEmail, PASSWORD, waiting } from './accounts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { hashes, post, signIn, WRONG } from './signIn.helpers'
import { held, identity, oldKindOfHash, query, stored, takeAddress, THIEF, tries } from './staffAccount.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// K12: wherever a student or company person gives their present password, it is compared with their own row and counted there.
// Here they move to another address while the request is under way, and somebody else takes the old one. The staff side of
// the same rule is in security.staffAccount.test.ts.

let payload: Payload
let q: ReturnType<typeof query>
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  q = query(payload)
  mail = fakeMail(payload)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => void (hashes.length = waiting.length = mail.length = 0))

const row = (id: string) => stored(payload, id, 'accounts')
const NEW = 'the-thiefs-choice-9'
const signedIn = async () => {
  const { id, email } = await newAccount(payload)
  const browser = new Browser()
  expect((await browser.send('POST', '/accounts/login', { email, password: PASSWORD })).status).toBe(200)
  return { id: String(id), email, browser }
}

describe.each<[string, object]>([
  ['/accounts/change-password', { newPassword: NEW }],
  ['/accounts/change-email', { email: 'thief-target@test.invalid' }],
  ['/accounts/delete', {}],
  ['/accounts/export', { format: 'json' }],
])('%s, held back while the address changes hands', (path, fields) => {
  const start = async () => {
    const victim = await signedIn()
    const request = held(victim.browser, 'POST', path)
    await request.arrived
    const { moved, thief } = await takeAddress(payload, 'accounts', victim)
    return { ...victim, request, moved, thief, before: await identity(payload, victim.id, 'accounts') }
  }

  it('the password of the new holder of the address is refused', async () => {
    const { id, email, request, moved, before } = await start()
    const { status, body } = await request.send({ ...fields, currentPassword: THIEF })
    expect(status).toBe(400)
    expect(JSON.stringify(body)).not.toContain(moved)
    expect(await identity(payload, id, 'accounts')).toEqual(before)
    expect((await row(id)).pending_email).toBeNull()
    expect((await signIn({ slug: 'accounts', email: moved })).status).toBe(200)
    expect((await signIn({ slug: 'accounts', email }, THIEF)).status).toBe(200)
  })

  it('a wrong one counts for the person who sent it, not for the new holder', async () => {
    const { id, request, thief } = await start()
    expect((await request.send({ ...fields, currentPassword: WRONG })).status).toBe(400)
    expect([await tries(payload, 'accounts', id), await tries(payload, 'accounts', thief)]).toEqual([1, 0])
  })
})

// These two find the person by the token in the link, so the address changes hands right after that.
describe.each(['/accounts/confirm', '/accounts/confirm-email-change'])('%s, while the address changes hands', (path) => {
  const start = async () => {
    const confirms = path === '/accounts/confirm'
    const token = `${crypto.randomUUID()}${crypto.randomUUID()}`.replaceAll('-', '')
    const { id, email } = await newAccount(payload)
    const next = newEmail()
    if (confirms) await q('UPDATE accounts SET _verified = false, _verificationtoken = $2 WHERE id = $1', [id, token])
    else await q(`UPDATE accounts SET pending_email = $2, pending_email_token_hash = encode(sha256(convert_to($3, 'UTF8')), 'hex'), pending_email_expires_at = now() + interval '1 hour' WHERE id = $1`, [id, next, token])
    const real = payload.db.findOne
    let change: Awaited<ReturnType<typeof takeAddress>> | undefined
    const spy = vi.spyOn(payload.db, 'findOne').mockImplementation((async (args: Parameters<typeof real>[0]) => {
      const found = await real.call(payload.db, args)
      if (!change && (found as { id?: string } | null)?.id === id) {
        spy.mockRestore() // making the other person reads too
        change = await takeAddress(payload, 'accounts', { id: String(id), email })
      }
      return found
    }) as typeof real)
    const send = async (password: string) => {
      try {
        const answer = await post(path, { token, password })
        expect(change, 'the address did not change hands').toBeDefined()
        return answer
      } finally {
        spy.mockRestore()
      }
    }
    const state = async () => {
      const { _verified, _verificationtoken, email: now, pending_email, hash } = await row(String(id))
      return { _verified, _verificationtoken, now, pending_email, hash }
    }
    return { id: String(id), send, state, thief: () => change!.thief, moved: () => change!.moved, before: await state() }
  }

  it('the password of the new holder of the address is refused', async () => {
    const { send, state, before, moved } = await start()
    expect((await send(THIEF)).status).toBe(400)
    expect(await state()).toEqual({ ...before, now: moved() })
  })

  it('a wrong one counts for the person of the link, not for the new holder', async () => {
    const { id, send, thief } = await start()
    expect((await send(WRONG)).status).toBe(400)
    expect([await tries(payload, 'accounts', id), await tries(payload, 'accounts', thief())]).toEqual([1, 0])
  })
})

it('as before: the right password works at each of them, gives its try back and is compared once', async () => {
  const { id, browser } = await signedIn()
  expect((await post('/accounts/change-email', { email: newEmail(), currentPassword: WRONG }, { browser })).status).toBe(400)
  for (const [path, fields] of [['change-email', { email: newEmail() }], ['export', { format: 'json' }], ['change-password', { newPassword: PASSWORD }], ['delete', {}]] as const) {
    const { salt } = await row(id)
    hashes.length = 0
    expect((await browser.send('POST', `/accounts/${path}`, { ...fields, currentPassword: PASSWORD })).status, path).toBe(200)
    expect(hashes.filter((h) => h.salt === salt), path).toHaveLength(1)
    if (path !== 'delete') expect(await tries(payload, 'accounts', id), path).toBe(1)
  }
  expect(await row(id)).toBeUndefined()
})

it('as before: a password stored by an older Payload is right too', async () => {
  const { id, browser, email } = await signedIn()
  await oldKindOfHash(payload, 'accounts', id, PASSWORD)
  expect((await browser.send('POST', '/accounts/change-password', { currentPassword: WRONG, newPassword: NEW })).status).toBe(400)
  expect((await browser.send('POST', '/accounts/change-password', { currentPassword: PASSWORD, newPassword: NEW })).status).toBe(200)
  expect((await signIn({ slug: 'accounts', email }, NEW)).status).toBe(200)
})
