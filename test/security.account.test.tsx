import type { Payload } from 'payload'
import type { ReactElement } from 'react'
import * as form from '../src/app/(frontend)/account/_lib/Form'
import * as forms from '../src/app/(frontend)/account/_lib/forms'
import * as fresh from '../src/app/(frontend)/account/_lib/Fresh'
import * as scanWatch from '../src/app/(frontend)/account/_lib/ScanWatch'
import * as time from '../src/app/(frontend)/account/_lib/Time'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ask, htmlOf, openPages, openWindow, studentBrowser, studentPages } from './accountPages.helpers'
import { fakeMail, newEmail, row, settle, signUpBody, tokenIn, waiting } from './accounts.helpers'
import { ANSWERS, offering, staffBrowser } from './applications.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { newSlot, MEET } from './portal.helpers'

const refresh = vi.hoisted(() => vi.fn())
const kept = vi.hoisted(() => [] as unknown[])
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({
  unstable_cache: (fn: (...a: unknown[]) => Promise<unknown>, key: unknown) => async (...a: unknown[]) => {
    const answer = await fn(...a)
    kept.push([key, a, answer])
    return answer
  },
  revalidateTag: vi.fn(),
}))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let student: Awaited<ReturnType<typeof studentBrowser>>
let other: typeof student
let company: typeof student
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let mine: string
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1') // so each browser has its own address and its own form limit
  payload = await payloadInstance()
  mail = fakeMail(payload)
  ;[student, other, company] = await Promise.all([studentBrowser(payload), studentBrowser(payload), studentBrowser(payload, { kind: 'company' })])
  adviser = await staffBrowser(payload, 'adviser')
  mine = (await student.post('/applications/start', { offering: await offering(payload) })).id
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  mail.length = waiting.length = 0
})

// What the server hands to the browser's components, as text: the page is walked as the server does, and every component
// of a 'use client' file is a border. A new file of that kind joins CLIENT; until then its hooks make this fail.
const CLIENT = new Set<unknown>([forms, form, time, fresh, scanWatch].flatMap((m) => Object.values(m)))
const given = async (node: unknown): Promise<string[]> => {
  if (Array.isArray(node)) return (await Promise.all(node.map(given))).flat()
  if (!node || typeof node !== 'object' || !('props' in node)) return []
  const { type, props } = node as ReactElement<{ children?: unknown }>
  if (CLIENT.has(type)) return [JSON.stringify(props)]
  return given(typeof type === 'function' ? await (type as (p: unknown) => unknown)(props) : props.children)
}
const own = () => [...studentPages, `/account/applications/${mine}`]
const back = (path: string) => `/account/sign-in?next=${encodeURIComponent(path)}`

describe('who sees a page', () => {
  it('a student sees every student page', async () => {
    for (const path of own()) expect((await ask(student, path)).status, path).toBe(200)
  })
  it.each(['a visitor', 'an Adviser', 'staff without 2-step'])('%s sees no student page, and comes back to it after signing in', async (who) => {
    const half = new Browser()
    if (who === 'staff without 2-step') await half.login(adviser.email)
    const browser = who === 'a visitor' ? new Browser() : who === 'an Adviser' ? adviser : half
    for (const path of own()) expect((await ask(browser, path)).redirect, path).toBe(back(path))
  })
  // Signed in already, so the sign-in page would only send them on: a bookmark, or the link after "forgot password".
  it('a company account sees no student page and goes to the company home', async () => {
    for (const path of own()) expect((await ask(company, path)).redirect, path).toBe('/account/company')
  })
  it('a session that has ended is a visitor', async () => {
    const gone = await studentBrowser(payload)
    await payload.db.pool.query('DELETE FROM accounts_sessions WHERE _parent_id = $1', [gone.id])
    expect((await ask(gone, '/account')).redirect).toBe(back('/account'))
  })
  it('when the database does not answer, a student gets the error page and not the sign-in form', async () => {
    const down = () => Promise.reject(new Error('connect ECONNREFUSED'))
    const spies = [vi.spyOn(payload, 'findByID').mockImplementation(down), vi.spyOn(payload.db.drizzle, 'execute').mockImplementation(down as never)]
    try {
      for (const path of ['/account', '/account/sign-in']) await expect(ask(student, path), path).rejects.toThrow('ECONNREFUSED')
      expect((await ask(new Browser(), '/account')).redirect).toBe(back('/account')) // no cookie, so nothing to ask
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })
  it('anyone sees the pages for signing in, except that a student and a company person skip the sign-in itself', async () => {
    for (const browser of [new Browser(), student, company, adviser]) {
      for (const path of openPages) {
        const seen = await ask(browser, path)
        if (browser === student && path === '/account/sign-in') expect(seen.redirect).toBe('/account')
        else if (browser === company && path === '/account/sign-in') expect(seen.redirect).toBe('/account/company')
        else expect(seen.status, path).toBe(200)
      }
    }
  })
  it('a company account sent to a student page, and staff, are told why', async () => {
    for (const browser of [company, adviser]) expect(await htmlOf(browser, back('/account/profile'))).toContain('not with a student account')
    expect(await htmlOf(new Browser(), '/account/sign-in')).not.toContain('not with a student account')
  })
})

// The menu and footer come from the cache that all visitors share.
it('nothing about a student goes into the shared cache or the footer, and into the menu only that somebody is signed in', async () => {
  const outside = (page: string) => [page.split('<main')[0], page.split('</main>')[1]]
  const visitor = outside(await htmlOf(new Browser(), '/account/sign-up'))
  expect(visitor.join()).toContain('<footer')
  kept.length = 0
  const signIn = '<li><a href="/account/sign-in">Sign in</a></li>'
  expect(visitor[0]).toContain(signIn)
  for (const path of own()) {
    const [top, bottom] = outside(await htmlOf(student, path))
    expect(bottom, path).toBe(visitor[1])
    const [entries] = top.match(/<li><a href="\/account">Your account<\/a><\/li><li><form.*?<\/form><\/li>/) ?? ['']
    expect(entries, path).toContain('Sign out')
    expect(top.replace(entries, signIn), path).toBe(visitor[0])
    for (const secret of [student.id, student.email, mine]) expect(top, path).not.toContain(secret)
  }
  expect(kept.length).toBeGreaterThan(0)
  for (const secret of [student.id, student.email, mine]) expect(JSON.stringify(kept)).not.toContain(secret)
})

describe('"return to"', () => {
  it.each(['//evil.invalid', '/\\evil.invalid', 'https://evil.invalid', 'javascript:alert(1)', '/..//evil.invalid', '/\t/evil.invalid', '%2F%2Fevil.invalid'])('%s leads to the overview, on the server and in the browser', async (next) => {
    expect((await ask(student, back(next))).redirect).toBe('/account')
    expect((await ask(student, `/account/sign-in?next=${next}`)).redirect).toBe('/account')
    const w = await openWindow()
    try {
      const visitor = new Browser()
      await w.open(visitor, back(next))
      w.fill({ email: other.email, password: 'not-a-real-password-1' })
      w.press('Sign in')
      expect(await w.goes()).toBe('/account')
    } finally {
      await w.close()
    }
  })
  it('a page of ours, with its query, is kept', async () => {
    expect((await ask(student, back('/account/saved?course=1'))).redirect).toBe('/account/saved?course=1')
  })
})

describe('only one\'s own', () => {
  it('another student\'s application, one that does not exist and a broken id are all 404', async () => {
    for (const id of [mine, crypto.randomUUID(), 'x', "1' OR '1'='1"]) expect((await ask(other, `/account/applications/${encodeURIComponent(id)}`)).status, id).toBe(404)
  })
  it('another student\'s rows are on no page', async () => {
    const booked = await newSlot(payload, adviser.id, `now() + interval '40 days'`, student.id, `${MEET}/mine`)
    await student.post('/messages/send', { body: 'only-for-iec' })
    const pages = await Promise.all(studentPages.map((path) => htmlOf(other, path)))
    for (const secret of [mine, booked, `${MEET}/mine`, 'only-for-iec', student.email, student.id]) expect(pages.join(''), secret).not.toContain(secret)
    const { rows } = await payload.db.pool.query('SELECT id FROM messages WHERE student_id = $1', [student.id])
    expect(await htmlOf(other, `/account/messages?before=${rows[0].id}`)).not.toContain('only-for-iec')
    // The same words are there for their owner.
    const ownPages = await Promise.all(studentPages.map((path) => htmlOf(student, path)))
    for (const text of [mine, `${MEET}/mine`, 'only-for-iec']) expect(ownPages.join(''), text).toContain(text)
  })
  // The visible page is not all: what a browser component is given goes to the browser too, shown or not.
  it('the browser gets no more of the account than the page needs', async () => {
    const { rows } = await payload.db.pool.query('SELECT id FROM accounts_sessions WHERE _parent_id = $1', [student.id])
    const { hash, salt } = (await row(payload, student.email))!
    for (const path of own()) {
      const data = (await given((await ask(student, path)).page)).join('\n')
      for (const secret of [hash, salt, rows[0].id, student.email, '2000-01-31']) expect(data, path).not.toContain(secret)
      expect(data, path).not.toMatch(/sessions|lastSigninAt|marketingConsentAt|pendingEmail|_verified|_strategy|agreementNote|statusNote|adviserName/)
      if (path === '/account/profile') expect(data).toContain('"marketingConsent"') // the walk does reach the forms
    }
  })
  it('no visible page holds a password hash, its salt or a session id', async () => {
    const { hash, salt } = (await row(payload, student.email))!
    const { rows } = await payload.db.pool.query('SELECT id FROM accounts_sessions WHERE _parent_id = $1', [student.id])
    for (const path of own()) {
      const page = await htmlOf(student, path)
      for (const secret of [hash, salt, rows[0].id]) expect(page, path).not.toContain(secret)
    }
  })
  it('never the staff note, nor who at IEC made a step', async () => {
    const s = await studentBrowser(payload)
    const { id } = await s.post('/applications/start', { offering: await offering(payload) })
    await s.post(`/applications/${id}/answers`, { answers: ANSWERS })
    await s.post(`/applications/${id}/send`, {})
    await payload.db.pool.query(`UPDATE users SET name = 'Zoe-The-Adviser' WHERE id = $1`, [adviser.id])
    expect((await adviser.change(id, { status: 'documents_needed', statusNote: 'SECRET-NOTE' })).status).toBe(200)
    const page = await htmlOf(s, `/account/applications/${id}`)
    expect(page).toContain('Documents needed')
    expect(page).toContain(ANSWERS.qualification)
    expect(page).not.toMatch(/SECRET-NOTE|Zoe-The-Adviser|documents_needed/)
  })
})

it('a script in a name, an answer, a message and the address is shown as text', async () => {
  const bad = '<script>alert(1)</script><img src=x onerror=alert(2)>"\'>'
  const s = await studentBrowser(payload, { name: bad })
  const { id } = await s.post('/applications/start', { offering: await offering(payload) })
  await s.post(`/applications/${id}/answers`, { answers: { ...ANSWERS, qualification: bad, note: `</textarea>${bad}` } })
  await s.post('/messages/send', { body: bad })
  const draft = await htmlOf(s, `/account/applications/${id}`)
  await s.post(`/applications/${id}/send`, {})
  const q = encodeURIComponent(bad)
  const pages = [draft, ...(await Promise.all(['/account', '/account/profile', '/account/messages', `/account/applications/${id}`].map((p) => htmlOf(s, p))))]
  for (const page of pages) expect(page).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
  for (const path of [`/account?done=${q}`, `/account/saved?course=${q}&done=${q}`, `/account/applications/new?course=${q}`, `/account/consultations?done=${q}`, '/account/saved?done=constructor']) pages.push(await htmlOf(s, path))
  for (const path of [`/account/sign-in?next=${q}&done=${q}`, `/account/confirm?token=${q}`, `/account/reset-password?token=${q}`, `/account/confirm-email-change?token=${q}`]) pages.push(await htmlOf(new Browser(), path))
  for (const page of pages) expect(page).not.toMatch(/<script>|<img/)
})

describe('a link from an email changes nothing until the button is pressed', () => {
  const everything = async (id: string) => JSON.stringify((await payload.db.pool.query('SELECT * FROM accounts WHERE id = $1', [id])).rows)

  it('confirm, with the password', async () => {
    const email = newEmail()
    const visitor = new Browser()
    await visitor.send('POST', '/accounts/sign-up', signUpBody(email))
    await settle()
    const token = tokenIn(mail[0])
    const { id } = (await row(payload, email))! as { id: string }
    const before = await everything(id)
    const w = await openWindow()
    try {
      await w.open(visitor, `/account/confirm?token=${token}`)
      expect(w.sent).toEqual([])
      expect(await everything(id)).toBe(before)
      w.fill({ password: 'wrong-password-123' }, 'form')
      w.press('Confirm')
      await w.says('not the password from the newest sign-up')
      expect(w.text()).not.toContain('confirmed all the same')
      expect(w.$('[role=alert]').querySelector('a')).toBeNull()
      expect((await row(payload, email))!._verified).toBe(false)
      w.fill({ password: 'not-a-real-password-1' }, 'form')
      w.press('Confirm')
      expect(await w.goes()).toBe('/account/sign-in?done=confirmed')
      expect((await row(payload, email))!._verified).toBe(true)
      // The link is used now: the route's own answer is shown, not the "may have worked" sentence. With a link to sign in (M4).
      await w.open(visitor, `/account/confirm?token=${token}`)
      w.fill({ password: 'not-a-real-password-1' }, 'form')
      w.press('Confirm')
      await vi.waitFor(() => expect(w.button('Confirm').getAttribute('aria-disabled')).toBe('false'))
      await vi.waitFor(() => expect(w.$('[role=alert]').textContent).not.toBe(''))
      expect(w.$('[role=alert]').textContent).toContain('This link does not work any more')
      expect(w.text()).not.toContain('confirmed all the same')
      expect(w.$('[role=alert]').querySelector('a')!.getAttribute('href')).toBe('/account/sign-in')
    } finally {
      await w.close()
    }
  })

  it('done, but the answer is lost: the page sends them to sign in, because the link works only once', async () => {
    const [email, moved] = [newEmail(), newEmail()]
    const visitor = new Browser()
    const token = async (path: string, body: object, to = email) => {
      mail.length = 0
      expect((await visitor.send('POST', path, body)).status).toBe(200)
      await settle()
      return tokenIn(mail.find((m) => m.to === to))
    }
    const w = await openWindow()
    const lose = async (page: string, button: string, says: string, password?: string) => {
      await w.open(visitor, page)
      if (password) w.fill({ password }, 'form')
      w.answerWith(async (url) => {
        expect((await visitor.fetch('POST', url.slice(4), JSON.stringify({ token: new URL(page, 'http://x').searchParams.get('token'), password }))).status).toBe(200)
        throw new TypeError('Failed to fetch')
      })
      w.press(button)
      await w.says(says)
      expect(w.text()).not.toContain('try again')
      expect(w.$('[role=alert] a').getAttribute('href')).toBe('/account/sign-in')
    }
    try {
      await lose(`/account/confirm?token=${await token('/accounts/sign-up', signUpBody(email))}`, 'Confirm', 'may be confirmed all the same. Try to sign in.', 'not-a-real-password-1')
      await lose(`/account/reset-password?token=${await token('/accounts/forgot-password', { email })}`, 'Save the new password', 'may be saved all the same. Try to sign in with it.', 'another-password-22')
      await visitor.send('POST', '/accounts/login', { email, password: 'another-password-22' })
      const move = await token('/accounts/change-email', { email: moved, currentPassword: 'another-password-22' }, moved)
      await lose(`/account/confirm-email-change?token=${move}`, 'Confirm', 'may be changed all the same. Try to sign in with the new one.', 'another-password-22')
      expect((await visitor.send('POST', '/accounts/login', { email: moved, password: 'another-password-22' })).status).toBe(200)
    } finally {
      await w.close()
    }
  })

  it('a new password, and a new email address', async () => {
    const s = await studentBrowser(payload)
    const visitor = new Browser()
    await visitor.send('POST', '/accounts/forgot-password', { email: s.email })
    await settle()
    const reset = tokenIn(mail[0])
    const w = await openWindow()
    try {
      let before = await everything(s.id)
      await w.open(visitor, `/account/reset-password?token=${reset}`)
      expect(w.sent).toEqual([])
      expect(await everything(s.id)).toBe(before)
      w.fill({ password: 'another-password-22' })
      w.press('Save the new password')
      expect(await w.goes()).toBe('/account')
      expect((await ask(visitor, '/account')).status).toBe(200) // signed in by it

      mail.length = 0
      const email = newEmail()
      await visitor.send('POST', '/accounts/change-email', { email, currentPassword: 'another-password-22' })
      await settle()
      const move = tokenIn(mail.find((m) => m.to === email))
      before = await everything(s.id)
      const stranger = new Browser()
      await w.open(stranger, `/account/confirm-email-change?token=${move}`)
      expect(w.sent).toEqual([])
      expect(await everything(s.id)).toBe(before)
      w.fill({ password: 'another-password-22' })
      w.press('Confirm')
      await w.says('Your email address was changed')
      expect((await row(payload, email))!.id).toBe(s.id)
    } finally {
      await w.close()
    }
  })

  it('a save link saves nothing', async () => {
    const { rows } = await payload.db.pool.query(`SELECT id FROM courses WHERE _status = 'published' AND archived_at IS NULL ORDER BY created_at DESC LIMIT 1`)
    expect(await htmlOf(other, `/account/saved?course=${rows[0].id}`)).toContain('Save &quot;')
    expect((await payload.db.pool.query('SELECT 1 FROM saved_items WHERE account_id = $1', [other.id])).rowCount).toBe(0)
  })
})
