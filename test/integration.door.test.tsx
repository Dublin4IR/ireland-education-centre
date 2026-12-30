import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ask, htmlOf, openWindow, studentBrowser } from './accountPages.helpers'
import { confirm, fakeMail, newEmail, PASSWORD, settle, tokenIn, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { StudentDoor } from '../src/components/StudentDoor'
import SiteLayout from '../src/app/(frontend)/(site)/layout'
import { signedOut } from '../src/typed'
import { a11yProblems } from './a11y'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let w: Awaited<ReturnType<typeof openWindow>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  mail = fakeMail(payload)
  w = await openWindow()
})
afterAll(async () => {
  await w.close()
  await payload.destroy()
})
const main = () => w.$('main').textContent
const linkTo = (words: string) => [...w.window.document.querySelectorAll('main a')].find((a) => a.textContent === words)?.getAttribute('href')

describe('M2: the page for somebody who opened /admin', () => {
  it.each([
    ['student', {}, 'You are signed in as a student.', '/account'],
    ['company', { kind: 'company', dateOfBirth: null }, 'You are signed in for a company.', '/account/company'],
  ])('a %s reads who is signed in, and gets to the staff sign-in after signing out', async (_, more, says, home) => {
    const s = await studentBrowser(payload, more)
    expect(await a11yProblems(await htmlOf(s, '/account/staff-only'))).toEqual([])
    await w.open(s, '/account/staff-only')
    expect(main()).toContain('This page is for IEC staff')
    expect(main()).toContain(says)
    expect(linkTo('Your account')).toBe(home)
    w.press('Sign out')
    expect(await w.goes()).toBe('/admin')
    expect((await s.send('GET', '/accounts/me')).body.user).toBeNull()
  })

  it('a visitor and staff are sent to /admin', async () => {
    for (const who of [new Browser(), await staffBrowser(payload, 'editor')]) expect((await ask(who, '/account/staff-only')).redirect).toBe('/admin')
  })
})

// Only the menu there is about the person: what somebody typed in the cost calculator or a quote is not lost, and may go on.
it('M1: signed out in another tab while something is typed on a public page: the page says that its menu is old', async () => {
  const s = await studentBrowser(payload)
  await w.show(s, '/calculator', async () => s.visit(() => SiteLayout({ children: <><h1>x</h1><form><input name="weeks" /></form></> })))
  await vi.waitFor(() => expect(localStorage.getItem('iec-here')).not.toContain('"out"')) // the guard is loaded late on public pages (src/site/Person.tsx)
  expect(w.text()).not.toContain('Reload this page')
  w.fill({ weeks: '12' }, 'main form')
  signedOut()
  w.window.dispatchEvent(new w.window.Event('focus'))
  await w.says('Reload this page before you use the menu.')
  expect(w.$<HTMLInputElement>('main input').value).toBe('12')
  w.press('Sign out') // of whoever is here now: not by this page
  await new Promise((r) => setTimeout(r, 50))
  expect(w.sent).toEqual([])
})

it('M3: both sign-in pages always say whom they are for, with a link to the other one', async () => {
  await w.open(new Browser(), '/account/sign-in')
  expect(main()).toContain('This page is for students and companies.')
  expect(linkTo('IEC staff: sign in here')).toBe('/admin')
  const staff = renderToStaticMarkup(<StudentDoor />)
  expect(staff).toContain('This page is for IEC staff.')
  expect(staff).toContain('href="/account/sign-in"')
  expect(payload.config.admin.components?.beforeLogin).toContain('/components/StudentDoor#StudentDoor')
})

it('M4: a used, a replaced and an invented confirm link: the same words, with a way to sign in; a wrong password has its own', async () => {
  const signUp = async (email: string) => {
    mail.length = 0
    expect((await new Browser().send('POST', '/accounts/sign-up', { name: 'N', email, dateOfBirth: '2000-01-31', password: PASSWORD, privacyNotice: true })).status).toBe(200)
    await settle()
    return tokenIn(mail[0])
  }
  const used = await signUp(newEmail())
  expect((await confirm(used)).status).toBe(200)
  const twice = newEmail()
  const replaced = await signUp(twice)
  const waits = await signUp(twice)
  const said: string[] = []
  for (const token of [used, replaced, 'invented']) {
    await w.open(new Browser(), `/account/confirm?token=${token}`)
    w.fill({ password: PASSWORD })
    w.press('Confirm')
    await w.says('If you confirmed your address before, just sign in.')
    expect(linkTo('Sign in')).toBe('/account/sign-in')
    said.push(main()!)
  }
  expect(new Set(said).size).toBe(1)
  await w.open(new Browser(), `/account/confirm?token=${waits}`)
  w.fill({ password: 'wrong-password-123' })
  w.press('Confirm')
  await w.says('This is not the password from the newest sign-up.')
  expect(linkTo('Sign in')).toBeUndefined()
})

it('M5: a wrong password and too many tries say the same true sentence, and never 10 minutes', async () => {
  const { email } = await studentBrowser(payload)
  const visitor = new Browser()
  const say = async (words: string) => {
    w.fill({ email, password: 'wrong-password-123' })
    w.press('Sign in')
    await w.says(words)
  }
  await w.open(visitor, '/account/sign-in')
  await say('you may have to wait up to an hour. A new password works at once.')
  expect(main()).not.toMatch(/Too many tries|10 minutes/)
  for (let i = 0; i < 9; i++) await visitor.send('POST', '/accounts/login', { email, password: 'wrong-password-123' })
  await say('Please wait an hour')
  expect(main()).toContain('you may have to wait up to an hour. A new password works at once.')
  expect(main()).not.toContain('10 minutes')
})

describe('M6: signing up', () => {
  it.each([
    ['/account/consultations', 'To book a consultation you need a free account.'],
    ['/account/saved?course=x', 'To save a course or a scholarship you need a free account.'],
    ['/account/applications/new?course=x', 'To apply for a course you need a free account.'],
  ])('%s: why an account is needed stands before the form, on both pages', async (next, why) => {
    for (const page of ['sign-in', 'sign-up']) {
      const html = await htmlOf(new Browser(), `/account/${page}?next=${encodeURIComponent(next)}`)
      expect(html.indexOf(why), page).toBeGreaterThan(0)
      expect(html.indexOf(why), page).toBeLessThan(html.indexOf('<form'))
      expect(await htmlOf(new Browser(), `/account/${page}`)).not.toContain('need a free account')
    }
  })

  it('a wrong box: a line about the password; then the address is repeated, with a way back that does not carry it', async () => {
    const email = newEmail()
    await w.open(new Browser(), '/account/sign-up?next=%2Faccount%2Fconsultations')
    w.fill({ name: 'N', email, dateOfBirth: '2020-01-31', password: PASSWORD, privacyNotice: true })
    expect(main()).not.toContain('type your password again')
    w.press('Create account')
    await w.says('Please type your password again too.')
    w.fill({ dateOfBirth: '2000-01-31', password: PASSWORD })
    w.press('Create account')
    await w.says(`an email is on its way to ${email}.`)
    expect(linkTo('Is this address wrong? Sign up again')).toBe('/account/sign-up?next=%2Faccount%2Fconsultations')
    expect(w.window.document.body.innerHTML).not.toMatch(/href="[^"]*(@|%40)/)
  })

  it('a used, a late and an invented reset link have words of ours', async () => {
    const { email } = await studentBrowser(payload)
    const link = () => payload.forgotPassword({ collection: 'accounts', data: { email }, disableEmail: true })
    const used = await link()
    expect((await new Browser().send('POST', '/accounts/reset-password', { token: used, password: PASSWORD })).status).toBe(200)
    const late = await link()
    await payload.db.pool.query("UPDATE accounts SET reset_password_expiration = now() - interval '1 minute' WHERE email = $1", [email])
    for (const token of [used, late, 'invented']) {
      await w.open(new Browser(), `/account/reset-password?token=${token}`)
      w.fill({ password: PASSWORD })
      w.press('Save the new password')
      await w.says('This link was used before, or it is too old. Ask for a new link below.')
      expect(main()).not.toContain('Token')
      expect(linkTo('Ask for a new link')).toBe('/account/forgot-password')
    }
  })
})
