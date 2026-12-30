import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { deletePerson } from '../src/accounts/deletePerson'
import { openWindow, studentBrowser } from './accountPages.helpers'
import { api, fakeMail, waiting } from './accounts.helpers'
import { ANSWERS, applicant, offering, staffBrowser } from './applications.helpers'
import { payloadInstance, staff } from './helpers'
import { PASSWORD } from './http'
import { MessagesView } from '../src/components/MessagesView'
import { wait } from './typedText.helpers'

// Saving some of the answers must not open a way around the rules on them (S1), and a text kept in a tab must never reach
// the next person at a shared computer (S4).
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => void (waiting.length = 0))
const stored = async (id: string) => (await payload.db.pool.query('SELECT * FROM applications WHERE id = $1', [id])).rows[0]

describe('saving some of the answers', () => {
  it('unknown and odd names are refused, and the good answer next to them is not stored', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    await s.answer(id)
    const before = await stored(id)
    const odd = [
      '{"iban": "x"}', '{"__proto__": {"note": "x"}}', '{"__proto__": null}', '{"constructor": "x"}', '{"toString": "x"}', '{"hasOwnProperty": "x"}', '{"prototype": {}}',
      '{"iban": ""}', '{"iban": null}', '{"": "x"}', '{"note.x": "x"}', '{"{note}": "x"}', '{"0": "x"}', '{"Note": "x"}', '{"\\u0000": "x"}', // also an empty one: a name nobody asked for
      '{"note": {"a": 1}}', '{"note": ["x"]}', '{"note": 5}', '{"note": false}', '{"note": "a\\u0000b"}', '{"note": "\\ud800"}', '{"qualificationYear": "2024"}', '{"payment": "IBAN IE00"}',
    ]
    for (const extra of odd) {
      const answers = extra.replace('{', '{"nationality": "Changed", ')
      const res = await api('POST', `/applications/${id}/answers`, undefined, { cookie: s.cookie }).catch(() => null) // no body at all
      if (res) expect(res.status).toBe(400)
      const { status } = await s.post(`/applications/${id}/answers`, JSON.parse(`{"answers": ${answers}}`))
      expect(status, extra).toBe(400)
      expect(await stored(id), extra).toEqual(before)
    }
    expect(({} as Record<string, unknown>).note).toBeUndefined()
  })

  it('somebody else\'s, a sent one and one that does not exist: nothing changes, and somebody else learns nothing', async () => {
    const [s, other, company] = [await applicant(payload), await applicant(payload), await applicant(payload, { kind: 'company' })]
    const [open, sent] = [await s.start(), await s.sent()]
    await s.answer(open)
    const before = [await stored(open), await stored(sent)]
    for (const answers of [{ note: 'X' }, { note: '' }, {}, { iban: 'X' }]) {
      const [theirs, theirSent, none] = [await other.answer(open, answers), await other.answer(sent, answers), await other.answer(crypto.randomUUID(), answers)]
      expect(theirs.status).toBe(404)
      expect([theirs.text, theirSent.text, theirSent.status]).toEqual([none.text, none.text, 404])
      expect((await s.answer(sent, answers)).status).toBe(409)
      for (const cookie of [company.cookie, undefined]) expect([401, 403]).toContain((await api('POST', `/applications/${open}/answers`, { answers }, { cookie })).status)
    }
    for (const role of ['admin', 'adviser', 'editor', 'sales', 'builder'] as const) {
      expect([401, 403], role).toContain((await (await staffBrowser(payload, role)).send('POST', `/applications/${open}/answers`, { answers: { note: 'X' } })).status)
    }
    expect([await stored(open), await stored(sent)]).toEqual(before)
  })

  it('only the answers change, whatever else is in the body', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    await s.answer(id)
    const before = await stored(id)
    expect((await s.post(`/applications/${id}/answers`, { answers: { note: 'x' }, status: 'offer', student: crypto.randomUUID(), submittedAt: '2026-01-01', id: crypto.randomUUID() })).status).toBe(200)
    expect(await stored(id)).toEqual({ ...before, answers: { ...ANSWERS, note: 'x' }, updated_at: expect.any(Date) })
  })

  it('many small saves cannot add up to more than the questions allow', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    for (let i = 0; i < 5; i++) expect((await s.answer(id, { note: 'x'.repeat(2000) })).status).toBe(200)
    expect((await stored(id)).answers).toEqual({ note: 'x'.repeat(2000) })
  })

  it('a save while the account is being deleted brings nothing back', async () => {
    const s = await applicant(payload)
    const id = await s.start()
    const [, ...saves] = await Promise.all([deletePerson(payload, s.id), ...Array.from({ length: 6 }, (_, i) => s.answer(id, { note: `n${i}` }))])
    for (const { status } of saves) expect([200, 401, 403, 404, 409]).toContain(status)
    expect(await stored(id)).toBeUndefined()
  })
})

describe('a text kept in the tab and the next person at this computer', () => {
  const SECRET = 'only for the adviser of A'
  let w: Awaited<ReturnType<typeof openWindow>>
  beforeEach(async () => void (w = await openWindow()))
  afterEach(() => w.close())

  // A types a message and some answers, and the login ends.
  const typedByA = async () => {
    const a = await studentBrowser(payload)
    const { id } = await a.post('/applications/start', { offering: await offering(payload) })
    await w.open(a, `/account/applications/${id}`)
    w.fill({ note: SECRET })
    await w.open(a, '/account/messages')
    w.fill({ body: SECRET })
    expect(w.stored()).toContain(SECRET)
    a.jar.clear()
    return a
  }
  const signInHere = async (browser: Awaited<ReturnType<typeof studentBrowser>>) => {
    browser.jar.clear()
    await w.open(browser, '/account/sign-in?next=%2Faccount%2Fmessages')
    w.fill({ email: browser.email, password: PASSWORD })
    w.press('Sign in')
    return w.goes()
  }

  it('another student signs in here: not on any page, not sent, not kept; also not when A comes back', async () => {
    const a = await typedByA()
    const b = await studentBrowser(payload)
    await w.open(b, await signInHere(b))
    await wait()
    expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe('')
    expect(w.stored()).not.toContain(SECRET)
    for (const page of ['/account', '/account/profile', '/account/documents']) {
      await w.open(b, page)
      expect(w.window.document.documentElement.outerHTML, page).not.toContain(SECRET)
    }
    await w.open(b, '/account/messages')
    w.fill({ body: 'from B' })
    w.press('Send')
    await w.says('Your message was sent.')
    expect((await payload.db.pool.query('SELECT 1 FROM messages WHERE body LIKE $1', [`%${SECRET}%`])).rowCount).toBe(0)
    await w.open(a, await signInHere(a))
    await wait()
    expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe('')
  })

  it('a company person signs in here: gone too', async () => {
    await typedByA()
    const company = await studentBrowser(payload, { kind: 'company' })
    await w.open(company, await signInHere(company))
    await wait()
    expect(w.stored()).not.toContain(SECRET)
  })

  it('the same student signs in here again: it is there', async () => {
    const a = await typedByA()
    await w.open(a, await signInHere(a))
    await vi.waitFor(() => expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe(SECRET))
  })

  it('a member of staff opens a conversation here: what a student typed is not in it, and gone', async () => {
    const a = await typedByA()
    const adviser = await staffBrowser(payload, 'adviser')
    await w.show(adviser, `/admin/collections/messages?student=${a.id}`, async () => MessagesView({ payload, user: staff(adviser.id, 'adviser'), searchParams: { student: a.id } } as never))
    await wait()
    expect(w.$<HTMLTextAreaElement>('textarea').value).toBe('')
    expect(w.stored()).not.toContain(SECRET)
  })
})
