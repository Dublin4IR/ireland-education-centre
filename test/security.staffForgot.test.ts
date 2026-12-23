import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { PASSWORD, api, fakeMail, newAccount, newEmail, settle, signIn, waiting } from './accounts.helpers'
import { atOnce, statements } from './connections.helpers'
import { raw } from './documents.helpers'
import { newStaff, payloadInstance } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// "Forgot password" for staff, and the 15 seconds between two reset emails for both kinds of login.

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
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const NEW_PASSWORD = 'another-password-22'
const HOST = { host: 'localhost:3000' } // a real request has one; Payload builds the staff link from it when it is our own
const ask = (login: string, email: unknown, headers: Record<string, string> = HOST) => api('POST', `/${login}/forgot-password`, { email }, { headers })
// What the admin screen sends: Payload's <Form> puts the fields as JSON into `_payload` of a multipart form.
const askByForm = (payloadField: string, ip = '10.20.30.40') => {
  const form = new FormData()
  form.append('_payload', payloadField)
  return raw(null, 'POST', '/users/forgot-password', form, { ...HOST, 'x-vercel-forwarded-for': ip })
}
const linkToken = () => {
  const [, address, token] = mail.at(-1)!.html.match(/href="([^"]*\/(?:admin\/reset\/|reset-password\?token=))([0-9a-f]+)"/)!
  return { address, token }
}

describe.each([
  { login: 'users', person: () => newStaff(payload, 'editor') },
  { login: 'accounts', person: () => newAccount(payload) },
])('$login: one reset email per person per 15 seconds', ({ login, person }) => {
  const asked = async (email: string) => {
    mail.length = 0
    expect((await ask(login, email)).status).toBe(200)
    await settle()
    return mail.map((m) => m.to)
  }
  const askedAgo = (email: string, seconds: number) =>
    payload.db.pool.query(`UPDATE ${login} SET reset_password_requested_at = now() - $2 * interval '1 second' WHERE email = $1`, [email, seconds])

  it('a second one only after 15 seconds, and until then the first link stays good', async () => {
    const { email } = await person()
    expect(await asked(email)).toEqual([email])
    const { token } = linkToken()
    expect(await asked(email)).toEqual([])
    expect(await asked(` ${email.toUpperCase()} `)).toEqual([])
    await askedAgo(email, 13)
    expect(await asked(email)).toEqual([])
    expect((await api('POST', `/${login}/reset-password`, { token, password: NEW_PASSWORD })).status).toBe(200)

    await askedAgo(email, 16)
    expect(await asked(email)).toEqual([email])
    expect(await asked(email)).toEqual([]) // the new one starts its own 15 seconds
  })

  it('one person does not use up the 15 seconds of another', async () => {
    const [first, second] = [await person(), await person()]
    expect([await asked(first.email), await asked(second.email)]).toEqual([[first.email], [second.email]])
  })

  it('14 at the same moment, with every connection free: one email', { timeout: 30_000 }, async () => {
    const { email } = await person()
    expect(await atOnce(payload, Array.from({ length: 14 }, () => () => ask(login, email)))).toEqual({ outcome: 'finishes', answers: { 200: 14 }, visitor: 200 })
    expect(mail.map((m) => m.to)).toEqual([email])
  })
})

describe('staff ask for a link', () => {
  it('the answer, its headers and the work before it are the same whether or not the address is known', async () => {
    const { email } = await newStaff(payload, 'editor')
    const off = await newStaff(payload, 'sales')
    await payload.update({ collection: 'users', id: off.id, data: { deactivatedAt: new Date().toISOString() } })
    await ask('users', newEmail()) // the first call of all may do more
    waiting.length = 0
    const answers = []
    for (const address of [newEmail(), email, email, off.email]) {
      let answer: Awaited<ReturnType<typeof ask>> | undefined
      const work = await statements(payload, async () => (answer = await ask('users', address)))
      answers.push({ status: answer!.status, text: answer!.text, headers: [...answer!.headers], work })
    }
    // Nothing is sent before the answer: the rest waits until it has gone out, so the time taken cannot tell either.
    expect(mail).toEqual([])
    expect(waiting).toHaveLength(4)
    for (const answer of answers) expect(answer).toEqual(answers[0])
    expect(answers[0].status).toBe(200)
  })

  it('10 an hour from one address, then 429 for a known and an unknown one alike', async () => {
    const { email } = await newStaff(payload, 'editor')
    await payload.db.pool.query('DELETE FROM form_rate')
    const send = (address: string, ip: string) => api('POST', '/users/forgot-password', { email: address }, { ip, headers: { 'x-forwarded-for': newEmail() } })
    for (let i = 0; i < 9; i++) expect((await send(newEmail(), '10.1.2.3')).status).toBe(200)
    expect((await askByForm(JSON.stringify({ email: newEmail() }), '10.1.2.3')).status).toBe(200) // the form counts too
    const refused = [await send(newEmail(), '10.1.2.3'), await send(email, '10.1.2.3')]
    for (const { status, json, headers } of refused) expect({ status, json, headers: [...headers] }).toEqual({ status: 429, json: { errors: [{ message: expect.any(String) }] }, headers: [...refused[0].headers] })
    expect((await askByForm(JSON.stringify({ email }), '10.1.2.3')).status).toBe(429)
    await settle()
    expect(mail).toEqual([])
    expect((await send(email, '10.1.2.4')).status).toBe(200)
  })

  it.each(['JSON', 'the form of the admin screen'])('by %s: the link in the email really changes the password, once', async (how) => {
    const { email } = await newStaff(payload, 'editor')
    expect((await (how === 'JSON' ? ask('users', email) : askByForm(JSON.stringify({ email })))).status).toBe(200)
    await settle()
    expect(mail.map((m) => m.to)).toEqual([email])
    const { address, token } = linkToken()
    expect(address).toBe('http://localhost:3000/admin/reset/')
    const reset = (password: string) => api('POST', '/users/reset-password', { token, password })
    expect((await reset(NEW_PASSWORD)).status).toBe(200)
    expect((await signIn(email, PASSWORD, 'users')).status).toBe(401)
    expect((await signIn(email, NEW_PASSWORD, 'users')).status).toBe(200)
    expect((await reset(PASSWORD)).status).toBe(403)
  })

  it('the link never goes to the host a visitor names', async () => {
    const { email } = await newStaff(payload, 'editor')
    const evil = { host: 'evil.test.invalid', 'x-forwarded-host': 'evil.test.invalid', origin: 'https://evil.test.invalid' }
    expect((await ask('users', email, evil)).status).toBe(200)
    await settle()
    expect(mail).toHaveLength(1)
    expect(mail[0].html).not.toContain('evil')
  })

  it('a hostile body gets a plain refusal, never a server error, and starts no work', async () => {
    const odd = [`' OR 1=1 --@test.invalid`, 'a@b.ie\r\nBcc: x@test.invalid', 'x'.repeat(100_000), `${'a'.repeat(250)}@test.invalid`, 'no-at-sign', '', { like: '%' }, ['a@test.invalid'], null, 0, true, undefined]
    for (const email of odd) {
      const label = String(JSON.stringify(email)).slice(0, 60)
      expect((await ask('users', email)).status, label).toBe(400)
      expect((await askByForm(JSON.stringify({ email }), crypto.getRandomValues(new Uint8Array(4)).join('.'))).status, `form: ${label}`).toBe(400)
    }
    for (const body of ['', '{', 'null', '[]', '"x"', '5']) {
      expect((await api('POST', '/users/forgot-password', body)).status, body).toBe(400)
      expect((await askByForm(body, crypto.getRandomValues(new Uint8Array(4)).join('.'))).status, `form: ${body}`).toBe(400)
    }
    expect([400, 415]).toContain((await api('POST', '/users/forgot-password', '{}', { headers: { 'content-type': 'text/plain' } })).status)
    expect(waiting).toEqual([])
  })
})
