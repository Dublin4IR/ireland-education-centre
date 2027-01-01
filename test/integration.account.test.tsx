import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { a11yProblems } from './a11y'
import { ask, htmlOf, openWindow, studentBrowser, studentPages } from './accountPages.helpers'
import { fakeMail, newEmail, PASSWORD, row, settle, tokenIn, waiting } from './accounts.helpers'
import { ANSWERS, staffBrowser } from './applications.helpers'
import { boxes, describedBy, groupOf } from './birthDate.helpers'
import { op, publish, rich } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { newSlot } from './portal.helpers'
import { CoursePage, document, GuidePage, HomePage, ScholarshipsPage, routes, seed, withSettings } from './public.helpers'
import GlobalNotFound from '../src/app/global-not-found'
import { getCourse } from '../src/site/data'
import { PORTAL } from '../src/site/portal'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let w: Awaited<ReturnType<typeof openWindow>>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  mail = fakeMail(payload)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  mail.length = waiting.length = 0
  refresh.mockClear()
  w = await openWindow()
})
afterEach(() => w.close())

const oneIntake = async (more: object = {}) => {
  const row = await publish(payload, 'offerings', { intakeYear: 2029, ...more })
  const course = await payload.findByID({ collection: 'courses', id: row.course as string, depth: 0 })
  return { offering: row.id, course: course.id, title: course.title }
}

it('a whole visit: sign up, confirm, sign in, save, apply, send, book, message, delete', async () => {
  const me = new Browser()
  const email = newEmail()
  const adviser = await staffBrowser(payload, 'adviser')
  const { course, offering, title } = await oneIntake({ applicationDeadline: '2029-03-01T12:00:00.000Z' })

  await w.open(me, '/account/sign-up')
  w.fill({ name: 'Test Student', email, dateOfBirth: '2000-01-31', password: PASSWORD, privacyNotice: true })
  w.press('Create account')
  await w.says('Check your email')
  await settle()
  expect((await row(payload, email))!.marketing_consent).toBe(false) // the second tick was left alone

  await w.open(me, `/account/confirm?token=${tokenIn(mail[0])}`)
  w.fill({ password: PASSWORD })
  w.press('Confirm')
  await w.open(me, (await w.goes()) && '/account/sign-in?done=confirmed&next=' + encodeURIComponent(`/account/saved?course=${course}`))
  await w.says('You can sign in now')
  w.fill({ email, password: PASSWORD })
  w.press('Sign in')
  await w.open(me, await w.goes())
  w.press(`Save: ${title}`)
  await w.open(me, await w.goes())
  await w.says('Courses')
  expect(w.$('[href^="/account/applications/new"]').getAttribute('href')).toBe(`/account/applications/new?course=${course}`)

  await w.open(me, `/account/applications/new?course=${course}`)
  await w.says('Main, September 2029, apply by 1 March 2029')
  expect(w.$<HTMLInputElement>('[name=offering]').value).toBe(offering)
  w.press('Start the application')
  const application = (await w.goes()).split('?')[0]
  await w.open(me, application)
  // Half of it, saved, then sent: the open questions are named at their fields, and what was typed stays.
  const { payment, ...half } = { ...ANSWERS, qualificationYear: '2024' }
  w.fill(half)
  w.press('Save')
  await w.says('Your answers are saved.')
  expect(refresh).toHaveBeenCalled()
  w.press('Save and send to IEC')
  await w.says('the application is not sent')
  const open = w.$('[name=payment]')
  expect(open.getAttribute('aria-invalid')).toBe('true')
  await vi.waitFor(() => expect(w.window.document.activeElement).toBe(open)) // the page moves it just after the text
  expect(w.$<HTMLInputElement>('[name=nationality]').value).toBe(ANSWERS.nationality)
  w.fill({ payment })
  w.press('Save and send to IEC')
  expect(await w.goes()).toBe(`${application}?done=sent`)
  const page = await htmlOf(me, `${application}?done=sent`)
  expect(page).toContain('Sent to IEC')
  expect(page).toContain('My family')
  expect(page).not.toContain('<textarea')
  expect(await htmlOf(me, '/account/applications')).toContain('Sent to IEC')

  const { id } = (await row(payload, email))! as { id: string }
  const at = `now() + interval '${20 + Math.floor(Math.random() * 300)} days'`
  const slot = await newSlot(payload, adviser.id, at)
  await w.open(me, '/account/consultations')
  w.fill({ slot })
  w.press('Book')
  await w.open(me, await w.goes())
  await w.says('Join the meeting')
  expect((await payload.db.pool.query('SELECT booked_by_id FROM consultation_slots WHERE id = $1', [slot])).rows[0].booked_by_id).toBe(id)
  w.press('Cancel this consultation')
  expect(await w.goes()).toBe('/account/consultations?done=cancelled')

  await w.open(me, '/account/messages')
  w.fill({ body: 'Hello\nIEC' })
  w.press('Send')
  await w.says('Your message was sent.')
  expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe('')
  expect(w.sent).toEqual(['POST /messages/send']) // nothing to mark as read
  expect((await adviser.send('POST', '/messages/reply', { student: id, body: 'Welcome' })).status).toBe(200)
  expect(await htmlOf(me, '/account')).toContain('You have 1 unread message.')
  await w.open(me, '/account/messages')
  await vi.waitFor(async () => expect(await htmlOf(me, '/account')).toContain('You have no unread messages.'))
  await w.says('Welcome')

  await w.open(me, '/account/profile')
  await w.says(/cancels a consultation you have booked and withdraws every application that is still open.*record of your sign-ins.*your answers are deleted too.*any proof of enrolment/s)
  w.fill({ currentPassword: PASSWORD }, 'form:last-of-type')
  w.press('Delete my account')
  expect(await w.goes()).toBe('/account/sign-in?done=account-deleted')
  expect(await row(payload, email)).toBeUndefined()
  expect(me.jar.get('payload-token')).toBeFalsy()
})

const hrefs = (page: string, text: string) => [...page.matchAll(/<a href="([^"]+)"[^>]*>([^<]*)<\/a>/g)].filter((m) => m[2] === text).map((m) => m[1].replaceAll('&amp;', '&'))

describe('from the public site', () => {
  it('every button opens the right place', async () => {
    const s = await seed(payload)
    const { course, scholarship } = s.ids
    const coursePage = await document(CoursePage, { params: { partner: s.slug(s.live.partner), course: s.slug(s.live.course) } })
    expect(hrefs(coursePage, 'Save')).toEqual([`/account/saved?course=${course}`])
    expect(hrefs(coursePage, 'Apply')).toEqual([`/account/applications/new?course=${course}`])
    const list = await document(ScholarshipsPage)
    expect(hrefs(list, 'Save')).toContain(`/account/saved?scholarship=${scholarship}`)
    const guide = await document(GuidePage)
    expect(hrefs(guide, 'Choose a course to apply for')).toEqual(['/courses'])
    for (const page of [coursePage, guide, await document(HomePage)]) expect(hrefs(page, 'Book a consultation')).toEqual(['/account/consultations'])
    for (const page of [coursePage, list, guide]) expect(hrefs(page, 'Sign in')).toEqual(['/account/sign-in'])

    // A student gets the page the button promises.
    const student = await studentBrowser(payload)
    expect(await htmlOf(student, `/account/saved?course=${course}`)).toContain(`aria-label="Save: Course ${s.live.course}"`)
    expect(await htmlOf(student, `/account/saved?scholarship=${scholarship}`)).toContain(`aria-label="Save: Award ${s.live.scholarship}"`)
    expect(await htmlOf(student, `/account/applications/new?course=${course}`)).toContain(`Course ${s.live.course}`)
    // With no course named there is a way to the list of them.
    expect(hrefs(await htmlOf(student, '/account/applications/new'), 'See all courses')).toEqual(['/courses'])
  })

  it.each(['save a course', 'save a scholarship', 'apply', 'book'])('a new visitor who pressed %s comes back to it after signing up', async (what) => {
    const { course } = await oneIntake()
    const scholarship = await publish(payload, 'scholarships', {})
    const wanted = { 'save a course': `/account/saved?course=${course}`, 'save a scholarship': `/account/saved?scholarship=${scholarship.id}`, apply: `/account/applications/new?course=${course}`, book: '/account/consultations' }[what]!
    const me = new Browser()
    const email = newEmail()
    const signIn = (await ask(me, wanted)).redirect!
    await w.open(me, signIn)
    await w.open(me, w.$('a[href^="/account/sign-up"]').getAttribute('href')!)
    // The way back for someone who has an account after all.
    expect(w.$('a[href^="/account/sign-in?"]').getAttribute('href')).toBe(signIn)
    w.fill({ name: 'New Person', email, dateOfBirth: '2000-01-31', password: PASSWORD, privacyNotice: true })
    w.press('Create account')
    await w.says('Check your email')
    await settle()
    await w.open(me, `/account/confirm?token=${tokenIn(mail[0])}`)
    w.fill({ password: PASSWORD })
    w.press('Confirm')
    await w.open(me, await w.goes())
    await w.says('You can sign in now')
    w.fill({ email, password: PASSWORD })
    w.press('Sign in')
    expect(await w.goes()).toBe(wanted)
    expect(Array.from({ length: w.window.localStorage.length }, (_, i) => w.window.localStorage.key(i))).toEqual(['iec-here']) // the way back was used once; whose browser it is stays (src/typed.ts)
    expect((await ask(me, wanted)).status).toBe(200)
  })

  it('with the portal switched off, no public page has a link to the account pages', async () => {
    const s = await seed(payload)
    const pages = async () => [...(await Promise.all(routes(s).map(([, Page, props]) => document(Page, props)))), renderToStaticMarkup(await GlobalNotFound())].join('')
    const restore = await withSettings(payload) // the pillar pages need them
    try {
      expect(await pages()).toContain('href="/account')
      PORTAL.open = false
      expect(await pages()).not.toContain('/account')
    } finally {
      PORTAL.open = true
      await restore()
    }
  })

  it('a way back left by one person is not used for the next', async () => {
    const s = await studentBrowser(payload)
    const leave = () => w.window.localStorage.setItem('iec-next', `${Date.now()} /courses`)
    const left = () => w.window.localStorage.getItem('iec-next')
    leave()
    await w.open(new Browser(), '/account/sign-in')
    w.fill({ email: s.email, password: 'wrong-password-123' })
    w.press('Sign in')
    await w.says('After 10 wrong tries')
    expect(left()).toContain('/courses') // nobody signed in
    w.fill({ password: PASSWORD })
    w.press('Sign in')
    expect(await w.goes()).toBe('/account')
    expect(left()).toBeNull()
    leave()
    await w.open(s, '/account/profile')
    w.press('Sign out')
    await w.goes()
    expect(left()).toBeNull()
  })

  it('the privacy notice is linked when it is published, and only then', async () => {
    const { docs } = await payload.find({ collection: 'pages', where: { slug: { equals: 'privacy' } }, limit: 1 })
    expect(docs, 'no test leaves one behind').toHaveLength(0)
    const link = async () => (await htmlOf(new Browser(), '/account/sign-up')).match(/<a href="\/pages\/privacy"[^>]*>Read the privacy/g)
    expect(await link()).toBeNull()
    const draft = await op(payload, 'create', 'pages', { title: 'Privacy', slug: 'privacy', body: rich(), lastUpdated: '2026-12-01T12:00:00.000Z' }, { draft: true })
    try {
      expect(await link()).toBeNull()
      await op(payload, 'update', 'pages', { _status: 'published' }, { id: draft.id })
      expect(await link()).toHaveLength(1)
      expect(await a11yProblems(await htmlOf(new Browser(), '/account/sign-up'))).toEqual([])
    } finally {
      // By hand: Payload refuses, because it was on the site.
      for (const text of ['DELETE FROM _pages_v WHERE parent_id = $1', 'DELETE FROM pages WHERE id = $1']) await payload.db.pool.query(text, [draft.id])
    }
  })

  it('saved rows link to their public pages, and to none that is gone', async () => {
    const s = await seed(payload)
    const student = await studentBrowser(payload)
    await student.post('/saved-items/save', { course: s.ids.course })
    await student.post('/saved-items/save', { scholarship: s.ids.scholarship })
    const address = `/courses/${s.slug(s.live.partner)}/${s.slug(s.live.course)}`
    const title = `Course ${s.live.course}`
    let page = await htmlOf(student, '/account/saved')
    expect(hrefs(page, title)).toEqual([address])
    expect(hrefs(page, `Award ${s.live.scholarship}`)).toEqual([`/scholarships#${s.ids.scholarship}`])
    expect(await document(ScholarshipsPage)).toContain(`<li id="${s.ids.scholarship}">`)
    await op(payload, 'update', 'partners', { archivedAt: '2026-12-02T12:00:00.000Z', _status: 'published' }, { id: s.ids.partner })
    expect(await getCourse(s.slug(s.live.partner), s.slug(s.live.course))).toBeNull()
    page = await htmlOf(student, '/account/saved')
    expect(page).not.toContain(address)
    expect(page).not.toContain('/scholarships#')
    expect(page).not.toContain('applications/new?course')
  })
})

it('the account home without an open application leads to the courses, and with one to that', async () => {
  const s = await studentBrowser(payload)
  const page = await htmlOf(s, '/account')
  expect(page).toContain('You have no open applications.')
  expect(hrefs(page, 'See all courses')).toEqual(['/courses'])
  expect(await a11yProblems(page)).toEqual([])
  await s.post('/applications/start', { offering: (await oneIntake()).offering })
  expect(hrefs(await htmlOf(s, '/account'), 'See all courses')).toEqual([])
})

it('sign-up says the same for an address that has an account', async () => {
  const { email } = await studentBrowser(payload)
  const says: (string | null)[] = []
  for (const address of [email, newEmail()]) {
    await w.open(new Browser(), '/account/sign-up')
    expect(w.text()).toContain('All fields are needed.')
    w.fill({ name: 'A', email: address, dateOfBirth: '2000-01-31', password: PASSWORD, privacyNotice: true, marketingConsent: true })
    w.press('Create account')
    await w.says('Check your email')
    expect(w.text(), 'about a form that is gone').not.toContain('All fields are needed.')
    says.push(w.text()!.replace(address, 'the typed address'))
  }
  expect(says[0]).toBe(says[1])
  await vi.waitFor(() => expect(w.window.document.activeElement!.textContent).toContain('Check your email')) // read out
})

it('an error is tied to its field; what was typed stays, the password does not', async () => {
  await w.open(new Browser(), '/account/sign-up')
  w.fill({ name: 'Young One', email: newEmail(), dateOfBirth: '2020-01-31', password: PASSWORD, privacyNotice: true })
  w.press('Create account')
  await w.says('You must be 18 or older to have an account.')
  const { day, month, year } = boxes(w.$('form'))
  const { group } = groupOf(day)
  expect([group, day, month, year].map(describedBy).join()).toContain('You must be 18 or older to have an account.')
  expect([day, month, year].some((box) => box.getAttribute('aria-invalid') === 'true')).toBe(true)
  expect([day.value, year.value]).toEqual(['31', '2020'])
  expect(w.$('[role=alert]').textContent).toContain('Please check the fields')
  expect(w.$<HTMLInputElement>('[name=name]').value).toBe('Young One')
  expect(w.$<HTMLInputElement>('[name=password]').value).toBe('')
  // The trap is told all went well, and nothing is made.
  const email = newEmail()
  w.fill({ email, dateOfBirth: '2000-01-31', password: PASSWORD, website: 'x' })
  w.press('Create account')
  await w.says('Check your email')
  await settle()
  expect(await row(payload, email)).toBeUndefined()
})

it('the sign-in error always adds both sentences', async () => {
  const { email } = await studentBrowser(payload)
  const unconfirmed = await studentBrowser(payload)
  await payload.db.pool.query('UPDATE accounts SET _verified = false WHERE id = $1', [unconfirmed.id])
  for (const [address, password] of [[email, 'wrong-password-123'], [newEmail(), PASSWORD], [unconfirmed.email, PASSWORD]]) {
    await w.open(new Browser(), '/account/sign-in')
    w.fill({ email: address, password })
    w.press('Sign in')
    await w.says('After 10 wrong tries you may have to wait up to an hour. A new password works at once.')
    expect(w.$('[role=alert]').textContent).toContain('Have you confirmed your email? Send the link again')
    expect(w.$('[role=alert] a').getAttribute('href')).toBe('/account/confirm')
    expect(w.$<HTMLInputElement>('[name=email]').value).toBe(address)
  }
})

it('the sign-in form says so when this address has tried too often, also with the right password', async () => {
  const { email } = await studentBrowser(payload)
  const visitor = new Browser()
  for (let i = 0; i < 10; i++) expect((await visitor.send('POST', '/accounts/login', { email, password: 'wrong-password-123' })).status).toBe(401)
  await w.open(visitor, '/account/sign-in')
  w.fill({ email, password: PASSWORD })
  w.press('Sign in')
  await w.says('Too many tries. Please wait an hour and try again.')
  expect(w.$('[role=alert]').textContent).toContain('A new password works at once.') // the way on
  expect(w.assign).not.toHaveBeenCalled()
})

it('links asked for by email say the same for everyone', async () => {
  for (const [page, button, sent] of [['/account/confirm', 'Send the link again', 'Please check your inbox'], ['/account/forgot-password', 'Send the link', 'Please check your inbox']]) {
    await w.open(new Browser(), page)
    w.fill({ email: newEmail() })
    w.press(button)
    await w.says(sent)
    expect(w.text()).not.toContain('Type your email address') // the box it speaks of is gone
  }
})

it('when the session has ended: typed text is kept and the way to go on is told, otherwise straight to sign-in and back', async () => {
  const s = await studentBrowser(payload)
  await w.open(s, '/account/messages')
  s.jar.clear()
  w.fill({ body: 'a long story' })
  w.press('Send')
  await w.says(/login has ended.*new tab/is)
  expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe('a long story')
  expect(w.$('[role=alert] a').getAttribute('href')).toBe('/account/sign-in?next=%2Faccount%2Fmessages')
  expect(w.assign).not.toHaveBeenCalled()

  const t = await studentBrowser(payload)
  const { course, title } = await oneIntake()
  await w.open(t, `/account/saved?course=${course}`)
  t.jar.clear()
  w.press(`Save: ${title}`)
  expect(await w.goes()).toBe(`/account/sign-in?next=${encodeURIComponent(`/account/saved?course=${course}`)}`)
})

it('a page made for one student is refused when another is signed in: nothing stored, no email, the right student still works', async () => {
  const [a, b] = [await studentBrowser(payload), await studentBrowser(payload)]
  const { course, offering, title } = await oneIntake()
  const slot = await newSlot(payload, (await staffBrowser(payload, 'adviser')).id, `now() + interval '${600 + Math.floor(Math.random() * 10_000)} days'`)
  const wrong = `a story for the wrong student ${Date.now()}`
  const count = async () =>
    JSON.stringify(
      (await payload.db.pool.query(`SELECT (SELECT count(*) FROM messages) m, (SELECT count(*) FROM saved_items) s, (SELECT count(*) FROM applications) p, (SELECT booked_by_id FROM consultation_slots WHERE id = $1) b`, [slot])).rows,
    )
  const sameBrowser = (as: typeof a) => { // somebody else signs in on the browser A's tab is in
    a.jar.clear()
    for (const [name, value] of as.jar) a.jar.set(name, value)
  }
  const refused = async (page: string, fill: Record<string, string>, button: string) => {
    a.jar.clear()
    await a.send('POST', '/accounts/login', { email: a.email, password: PASSWORD })
    await w.open(a, page)
    w.fill(fill)
    sameBrowser(b)
    const before = await count()
    mail.length = 0
    w.press(button)
    await w.says('This was not saved. Copy what you typed, then reload this page.')
    expect(w.text()).not.toContain('try again')
    expect(w.$('[role=alert]').querySelector('a')).toBeNull()
    expect(w.assign).not.toHaveBeenCalled()
    expect(await count()).toBe(before)
    await settle()
    expect(mail).toEqual([])
    return before
  }
  await refused('/account/messages', { body: wrong }, 'Send')
  expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe(wrong)
  // The page read again in place after B signed in: the text is still A's, and so is the id.
  await w.redraw('/account/messages')
  w.press('Send')
  await vi.waitFor(() => expect(w.button('Send').getAttribute('aria-disabled')).toBe('false'))
  await w.says('This was not saved.')
  expect((await payload.db.pool.query('SELECT count(*) FROM messages WHERE body = $1', [wrong])).rows[0].count).toBe('0')
  await refused(`/account/saved?course=${course}`, {}, `Save: ${title}`)
  await refused(`/account/applications/new?course=${course}`, { offering }, 'Start the application')
  await refused('/account/consultations', { slot }, 'Book')
  // A malformed or made-up value is refused cleanly, without a server error.
  for (const id of ['', 'x'.repeat(5000), '00000000-0000-0000-0000-000000000000', a.id.toUpperCase() + ' ']) {
    expect((await b.fetch('POST', '/messages/send', JSON.stringify({ body: 'hi' }), { 'x-iec-student': id })).status, id).toBe(403)
  }
  // The profile form after a refresh in place: B's id in the path, A's in the header. Refused, and nothing changes.
  const phone = async () => (await payload.db.pool.query('SELECT phone FROM accounts WHERE id = $1', [b.id])).rows[0].phone
  const patch = (header: string) => b.fetch('PATCH', `/accounts/${b.id}`, JSON.stringify({ phone: '+353 1 555 0100' }), { 'x-iec-student': header })
  const before = await phone()
  expect((await patch(a.id)).status).toBe(403)
  expect(await phone()).toBe(before)
  expect((await patch(b.id)).status).toBe(200)
  expect(await phone()).toBe('+353 1 555 0100')
  // The right student, with the right page, still works.
  a.jar.clear()
  await a.send('POST', '/accounts/login', { email: a.email, password: PASSWORD })
  await w.open(a, '/account/messages')
  w.fill({ body: `for me ${wrong}` })
  w.press('Send')
  await w.says('Your message was sent.')
  expect((await payload.db.pool.query('SELECT student_id FROM messages WHERE body = $1', [`for me ${wrong}`])).rows[0].student_id).toBe(a.id)
})

it('every signed-in form and field switches autocomplete off, except the password ones', async () => {
  const s = await studentBrowser(payload)
  const { course, offering } = await oneIntake()
  const { id } = await s.post('/applications/start', { offering })
  const pages = [...studentPages, `/account/saved?course=${course}`, `/account/applications/new?course=${course}`, `/account/applications/${id}`]
  let forms = 0
  for (const page of pages) {
    const html = await htmlOf(s, page)
    for (const tag of html.match(/<form\b[^>]*>/g) ?? []) {
      forms++
      expect(tag, page).toMatch(/autoComplete="off"/i)
    }
    for (const tag of html.match(/<(input|textarea|select)\b[^>]*>/g) ?? []) {
      if (/type="(password|hidden)"/.test(tag)) continue
      expect(tag, page).toMatch(/autoComplete="off"/i)
    }
  }
  expect(forms).toBeGreaterThan(8)
  // The open forms keep their tokens, for people who are not signed in.
  expect(await htmlOf(new Browser(), '/account/sign-in')).toMatch(/autoComplete="email"/i)
})

it('refused while the database is down: no word of a lost session, and the text stays', async () => {
  const s = await studentBrowser(payload)
  await w.open(s, '/account/messages')
  w.fill({ body: 'a long story' })
  const down = () => Promise.reject(new Error('connect ECONNREFUSED'))
  const spies = [vi.spyOn(payload, 'findByID').mockImplementation(down), vi.spyOn(payload.db.drizzle, 'execute').mockImplementation(down as never)]
  try {
    w.answerWith(async () => Response.json({ errors: [{ message: 'Sign in again and retry.' }] }, { status: 401 })) // as the built site answers
    w.press('Send')
    await w.says('Please wait a moment and try again.')
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  expect(w.text()).not.toMatch(/not signed in|login has ended/)
  expect(w.assign).not.toHaveBeenCalled()
  expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe('a long story')
  // The database is back before the second question: somebody is signed in, so the page says copy and reload, still no word of a lost session.
  w.answerWith(async () => Response.json({ errors: [{ message: 'x' }] }, { status: 401 }))
  w.press('Send')
  await vi.waitFor(() => expect(w.button('Send').getAttribute('aria-disabled')).toBe('false'))
  await w.says('This was not saved. Copy what you typed, then reload this page.')
  expect(w.text()).not.toMatch(/not signed in|login has ended/)
  w.press('Send')
  await w.says('Your message was sent.')
})

it('leaving with typed text asks first; saved or untouched text does not', async () => {
  const s = await studentBrowser(payload)
  await w.open(s, '/account/messages')
  const asks = () => {
    const event = new w.window.Event('beforeunload', { cancelable: true })
    w.window.dispatchEvent(event)
    return event.defaultPrevented
  }
  expect(asks()).toBe(false)
  w.fill({ body: 'x' })
  expect(asks()).toBe(true)
  w.press('Send')
  await w.says('Your message was sent.')
  expect(asks()).toBe(false)
})

it('a changed choice or tick counts as unsaved too', async () => {
  const s = await studentBrowser(payload)
  const { id } = await s.post('/applications/start', { offering: (await oneIntake()).offering })
  const asks = () => {
    const event = new w.window.Event('beforeunload', { cancelable: true })
    w.window.dispatchEvent(event)
    return event.defaultPrevented
  }
  await w.open(s, '/account/profile')
  expect(asks()).toBe(false)
  w.fill({ marketingConsent: true })
  expect(asks()).toBe(true)
  await w.open(s, `/account/applications/${id}`)
  expect(asks()).toBe(false)
  w.fill({ payment: 'loan' })
  expect(asks()).toBe(true)
  w.press('Save')
  await w.says('Your answers are saved.')
  expect(asks()).toBe(false)
  // And when the session has ended.
  w.fill({ payment: 'self' })
  s.jar.clear()
  w.press('Save')
  await w.says(/login has ended.*new tab/is)
  expect(w.assign).not.toHaveBeenCalled()
})

it('an old tab sends only what was changed in it, so a withdrawn consent stays withdrawn', async () => {
  const s = await studentBrowser(payload, { marketingConsent: true, phone: '1111111' })
  const read = async () => (({ marketing_consent, marketing_consent_at, phone, country }) => ({ marketing_consent, marketing_consent_at, phone, country }))((await row(payload, s.email))! as Record<string, unknown>)
  await w.open(s, '/account/profile')
  expect((await s.send('PATCH', `/accounts/${s.id}`, { marketingConsent: false, country: 'Elsewhere' })).status).toBe(200) // the other tab
  w.fill({ phone: '2222222' })
  w.press('Save')
  await w.says('Saved.')
  expect(await read()).toEqual({ marketing_consent: false, marketing_consent_at: null, phone: '2222222', country: 'Elsewhere' })
  // The page is read again: it shows what is stored, keeps what is typed meanwhile, and the old values stay unsent.
  w.fill({ name: 'Typed Meanwhile' })
  expect((await s.send('PATCH', `/accounts/${s.id}`, { name: 'The Other Tab' })).status).toBe(200)
  // Typed and saved here, or a choice: the browser and React leave both alone, so the page has to show the new ones.
  expect((await s.send('PATCH', `/accounts/${s.id}`, { phone: '3333333', levelWanted: 'master' })).status).toBe(200)
  await w.redraw('/account/profile')
  expect(w.$<HTMLInputElement>('[name=phone]').value).toBe('3333333')
  expect(w.$<HTMLInputElement>('[name=levelWanted]').value).toBe('master')
  expect(w.$<HTMLInputElement>('[name=marketingConsent]').checked).toBe(false)
  expect(w.$<HTMLInputElement>('[name=country]').value).toBe('Elsewhere')
  expect(w.$<HTMLInputElement>('[name=name]').value).toBe('Typed Meanwhile')
  const body = vi.spyOn(JSON, 'stringify')
  // "Saved." is still there from before, so wait for the row, and then for the button.
  const free = async (field: string, value: unknown) => {
    await vi.waitFor(async () => expect((await row(payload, s.email))![field]).toBe(value), 10_000)
    await vi.waitFor(() => expect(w.button('Save').getAttribute('aria-disabled')).toBe('false'), 10_000)
  }
  w.press('Save')
  await free('name', 'Typed Meanwhile')
  expect(body.mock.calls.map(([b]) => b)).toContainEqual({ name: 'Typed Meanwhile' })
  body.mockRestore()
  w.sent.length = 0
  w.press('Save')
  await w.says('Nothing was changed')
  expect(w.sent).toEqual([])
  w.fill({ marketingConsent: true })
  w.press('Save')
  await free('marketing_consent', true)
})

it('a test name or score without "Yes" is asked about, not dropped', async () => {
  const s = await studentBrowser(payload)
  const { id } = await s.post('/applications/start', { offering: (await oneIntake()).offering })
  for (const [englishTest, more] of [['', { englishTestName: 'ETAPP' }], ['not_yet', { englishTestScore: '7' }]] as const) {
    w.window.sessionStorage.clear() // each time a new tab: what was typed and refused is kept for this one
    await w.open(s, `/account/applications/${id}`)
    w.fill({ englishTest, ...more })
    w.press('Save')
    await w.says('You gave the name or score of a test.')
    await vi.waitFor(() => expect(w.window.document.activeElement).toBe(w.$('[name=englishTest]')))
    expect(w.sent).toEqual([])
  }
  w.fill({ englishTest: 'taken' })
  w.press('Save')
  await w.says('Your answers are saved.')
  expect((await payload.db.pool.query('SELECT answers FROM applications WHERE id = $1', [id])).rows[0].answers).toEqual({ englishTest: 'taken', englishTestScore: '7' })
})

it('sent, but the answer is lost: the page does not claim to know', async () => {
  const s = await studentBrowser(payload)
  const { id } = await s.post('/applications/start', { offering: (await oneIntake()).offering })
  await w.open(s, `/account/applications/${id}`)
  w.fill({ ...ANSWERS, qualificationYear: '2024' })
  w.answerAt(/\/send$/, async () => {
    await s.post(`/applications/${id}/send`, {})
    throw new TypeError('Failed to fetch')
  })
  w.press('Save and send to IEC')
  await w.says('We do not know whether the application was sent. Reload this page to see.')
  expect(w.text()).not.toContain('is not sent')
  // The answers are stored, so the reload it asks for brings no question.
  const leave = new w.window.Event('beforeunload', { cancelable: true })
  w.window.dispatchEvent(leave)
  expect(leave.defaultPrevented).toBe(false)
  expect(refresh).not.toHaveBeenCalled()
  expect(await htmlOf(s, `/account/applications/${id}`)).toContain('You sent this application.')
})

it('what just happened is said once, and only when it is so', async () => {
  const s = await studentBrowser(payload)
  const { id } = await s.post('/applications/start', { offering: (await oneIntake()).offering })
  const says = async (path: string) => (await htmlOf(s, path)).match(/<p role="status">([^<]+)</)?.[1]
  expect(await says(`/account/applications/${id}?done=started`)).toContain('is started')
  expect(await says(`/account/applications/${id}?done=sent`)).toBeUndefined()
  expect(await says('/account/consultations?done=booked')).toBeUndefined()
  expect(await says('/account/consultations?done=cancelled')).toContain('is cancelled')
  expect(await says('/account/consultations?done=sent')).toBeUndefined()
  expect(await says('/account/saved?done=item-saved')).toBeUndefined()
  await newSlot(payload, (await staffBrowser(payload, 'adviser')).id, `now() + interval '${500 + Math.floor(Math.random() * 10_000)} days'`, s.id)
  expect(await says('/account/consultations?done=booked')).toContain('is booked')
  expect(await says('/account/consultations?done=cancelled')).toBeUndefined()
  await w.open(s, '/account/consultations?done=booked&x=1')
  await vi.waitFor(() => expect(w.window.location.search).toBe('?x=1'))
  await w.says('Your consultation is booked.')
})

it('the overview names the next consultation that has not begun, and the one that runs', async () => {
  const s = await studentBrowser(payload)
  const adviser = await staffBrowser(payload, 'adviser')
  await newSlot(payload, adviser.id, `now() - interval '5 minutes'`, s.id)
  const running = await htmlOf(s, '/account')
  expect(running).toContain('Your consultation has started.')
  expect(running).not.toMatch(/See or cancel it|no consultation booked/)
  const later = await newSlot(payload, adviser.id, `now() + interval '20 days'`, s.id)
  const { rows } = await payload.db.pool.query('SELECT starts_at FROM consultation_slots WHERE id = $1', [later])
  expect(await htmlOf(s, '/account')).toMatch(new RegExp(`<time[^>]*"${rows[0].starts_at.toISOString()}".*See or cancel it`, 's'))
})

it('a page that "Back" brings from memory is loaded again', async () => {
  await w.open(new Browser(), '/account/sign-in')
  const reload = vi.fn()
  w.window.location.reload = reload
  const show = (persisted: boolean) => w.window.dispatchEvent(Object.assign(new w.window.Event('pageshow'), { persisted }))
  show(false)
  expect(reload).not.toHaveBeenCalled()
  show(true)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('no button works before the scripts are ready, and without them the page says why', async () => {
  const s = await studentBrowser(payload)
  for (const page of [await htmlOf(s, '/account/messages'), await htmlOf(s, '/account/profile'), await htmlOf(new Browser(), '/account/sign-up')]) {
    const buttons = page.match(/<button[^>]*>/g)!
    expect(buttons.filter((b) => !b.includes('disabled=""'))).toEqual([])
    expect(page).toMatch(/<noscript><p>[^<]*need JavaScript/)
  }
  await w.open(s, '/account/messages')
  expect((w.button('Send') as HTMLButtonElement).disabled).toBe(false)
})

it('too many tries, a dead network, a broken answer, and a double press', async () => {
  const s = await studentBrowser(payload)
  await w.open(s, '/account/messages')
  const cases: [() => Promise<Response>, string][] = [
    [async () => Response.json({ errors: [{ message: 'x' }] }, { status: 429 }), 'Too many tries'],
    [async () => new Response('<html>', { status: 502 }), 'That did not work'],
    [() => Promise.reject(new TypeError('Failed to fetch')), 'We could not reach the site'],
    [async () => Response.json({ errors: [{ message: 'relation "x" does not exist' }] }, { status: 500 }), 'That did not work'],
  ]
  w.fill({ body: 'once' })
  for (const [answer, says] of cases) {
    w.answerWith(answer)
    w.press('Send')
    await w.says(says)
    expect(w.text()).not.toContain('relation')
    // Perhaps it was sent: look first, do not just send it again.
    if (says !== 'Too many tries') {
      expect(w.text()).toContain('reload this page and look')
      expect(w.text()).not.toContain('try again')
    }
    expect(w.$<HTMLTextAreaElement>('[name=body]').value).toBe('once')
  }
  w.sent.length = 0
  w.press('Send')
  w.press('Send')
  await w.says('Your message was sent.')
  expect(w.sent).toEqual(['POST /messages/send'])
})

it('profile: details, consent, password, email, the download and signing out', async () => {
  const s = await studentBrowser(payload)
  await w.open(s, '/account/profile')
  w.fill({ name: 'New Name', phone: '+353 1 000 0000', country: 'Example', levelWanted: 'master', intakeWanted: 'September 2027', marketingConsent: true })
  w.press('Save')
  await w.says('Saved.')
  expect(await row(payload, s.email)).toMatchObject({ name: 'New Name', phone: '+353 1 000 0000', country: 'Example', level_wanted: 'master', intake_wanted: 'September 2027', marketing_consent: true })
  await w.open(s, '/account/profile')
  expect(w.$<HTMLInputElement>('[name=country]').value).toBe('Example')
  w.fill({ levelWanted: '', marketingConsent: false })
  w.press('Save')
  await w.says('Saved.')
  expect(await row(payload, s.email)).toMatchObject({ level_wanted: null, marketing_consent: false })

  await w.open(s, '/account/profile')
  const form = (button: string) => `main > form:nth-of-type(${[...w.window.document.querySelectorAll('main > form')].findIndex((f) => f.textContent!.includes(button)) + 1})`
  w.fill({ currentPassword: 'wrong-password-123', newPassword: 'another-password-22' }, form('Change password'))
  w.press('Change password')
  await w.says('The current password is not right.')
  w.fill({ currentPassword: PASSWORD, newPassword: 'another-password-22' }, form('Change password'))
  w.press('Change password')
  await w.says('Your password was changed.')

  const moved = newEmail()
  w.fill({ email: moved, currentPassword: 'another-password-22' }, form('Change email address'))
  w.press('Change email address')
  await w.says('an email is on its way to the new address')
  expect(await htmlOf(s, '/account/profile')).toContain(`Waiting for you to open the link we sent to ${moved}`)

  const files: Blob[] = []
  const make = vi.spyOn(URL, 'createObjectURL').mockImplementation((b) => (files.push(b as Blob), 'blob:x'))
  w.fill({ format: 'json', currentPassword: 'another-password-22' }, form('Download'))
  w.press('Download')
  await w.says('Your file is ready.')
  make.mockRestore()
  w.fill({ format: 'pdf', currentPassword: 'another-password-22' }, form('Download'))
  w.answerWith(async () => Response.json({ errors: [{ message: 'x' }] }, { status: 500 }))
  w.press('Download')
  await w.says('Please choose JSON instead.')
  expect(JSON.parse(await files[0].text()).account.email).toBe(s.email)

  const second = new Browser()
  await second.send('POST', '/accounts/login', { email: s.email, password: 'another-password-22' })
  w.press('Sign out on all devices')
  expect(await w.goes()).toBe('/account/sign-in?done=signed-out')
  for (const b of [s, second]) expect((await b.send('GET', '/accounts/me')).body.user).toBeNull()
  // Again on a page that was still open: one device is fine, for all of them one has to be signed in.
  const t = await studentBrowser(payload)
  await w.open(t, '/account/profile')
  t.jar.clear()
  w.press('Sign out')
  expect(await w.goes()).toBe('/account/sign-in?done=signed-out')
  const u = await studentBrowser(payload)
  await w.open(u, '/account/profile')
  u.jar.clear()
  w.press('Sign out on all devices')
  expect(await w.goes()).toBe('/account/sign-in?next=%2Faccount%2Fprofile')
})

it('a saved course that left the site, a scholarship, and removing them', async () => {
  const s = await studentBrowser(payload)
  const { course } = await oneIntake()
  const scholarship = await publish(payload, 'scholarships', { title: 'Award One' })
  await s.post('/saved-items/save', { course })
  await s.post('/saved-items/save', { scholarship: scholarship.id })
  await op(payload, 'update', 'courses', { archivedAt: '2026-12-02T12:00:00.000Z', _status: 'published' }, { id: course })
  await w.open(s, `/account/saved?course=${course}`)
  await w.says('No longer offered')
  await w.says('it cannot be saved')
  await w.says('Award One')
  expect(w.window.document.querySelectorAll('a[href*="applications/new"]')).toHaveLength(0)
  w.press('Remove: No longer offered')
  expect(await w.goes()).toBe('/account/saved?done=removed')
  await w.open(s, `/account/saved?scholarship=${scholarship.id}`)
  await w.says('"Award One" is in your list.')
  w.press('Remove: Award One')
  await w.goes()
  await w.open(s, `/account/saved?scholarship=${scholarship.id}`)
  w.press('Save: Award One')
  await w.goes()
  expect((await payload.db.pool.query('SELECT course_id, scholarship_id FROM saved_items WHERE account_id = $1', [s.id])).rows).toEqual([{ course_id: null, scholarship_id: scholarship.id }])
})

it('starting an application: only intakes that can still be applied for', async () => {
  const s = await studentBrowser(payload)
  const { course, offering } = await oneIntake()
  const { campus } = await payload.findByID({ collection: 'offerings', id: offering, depth: 0 })
  const add = (more: object, draft = false) => publish(payload, 'offerings', { course, campus, ...more, ...(draft ? { _status: 'draft' } : {}) })
  await add({ intakeYear: 2030, intakeMonth: 1 })
  await add({ intakeYear: 2026, intakeMonth: 1 })
  await add({ intakeYear: 2031, intakeMonth: 1, applicationDeadline: '2026-01-01T12:00:00.000Z' })
  await add({ intakeYear: 2032, intakeMonth: 1 }, true)
  await w.open(s, `/account/applications/new?course=${course}`)
  expect([...w.window.document.querySelectorAll('fieldset label')].map((l) => l.textContent!.trim())).toEqual(['Main, September 2029', 'Main, January 2030'])
  for (const [query, says] of [['', 'Choose a course first'], ['?course=x', 'not offered any more'], [`?course=${crypto.randomUUID()}`, 'not offered any more']]) {
    expect(await htmlOf(s, `/account/applications/new${query}`)).toContain(says)
  }
  w.$<HTMLInputElement>('[name=offering]', 1).checked = true
  w.press('Start the application')
  await w.open(s, await w.goes())
  await w.says('January 2030')
  // A year that is no number is answered at its field, not dropped.
  w.fill({ qualificationYear: 'abcd' })
  w.press('Save')
  await w.says('Enter a year from 1950')
  w.press('Delete this application')
  expect(await w.goes()).toBe('/account/applications?done=draft-deleted')
  expect(await htmlOf(s, '/account/applications')).toContain('You have no applications yet.')
})

it('booking: one time is shown once, and a time just taken stays on the page with the reason', async () => {
  const [a, b, s, fast] = [await staffBrowser(payload, 'adviser'), await staffBrowser(payload, 'adviser'), await studentBrowser(payload), await studentBrowser(payload)]
  const at = `date_trunc('minute', now()) + interval '${400 + Math.floor(Math.random() * 10_000)} days'`
  const slots = [await newSlot(payload, a.id, at), await newSlot(payload, b.id, at)]
  await w.open(s, '/account/consultations')
  await w.says('Times are shown in this time zone: ')
  const here = [...w.window.document.querySelectorAll('option')].filter((o) => slots.includes(o.getAttribute('value')!))
  expect(here).toHaveLength(1)
  const slot = here[0].getAttribute('value')!
  await fast.post('/consultation-slots/book', { slot })
  w.fill({ slot })
  w.press('Book')
  await w.says('This time was just taken')
  expect(refresh).toHaveBeenCalled()
  expect(await htmlOf(s, '/account/consultations')).toContain(slots.find((x) => x !== slot)!) // the other Adviser's
  // While one runs, its link stays, it cannot be cancelled, and the next one can be booked.
  await newSlot(payload, a.id, `now() - interval '${5 + Math.floor(Math.random() * 20)} minutes'`, s.id)
  const page = await htmlOf(s, '/account/consultations')
  expect(page).toMatch(/Join the meeting.*It has started\..*Book a time/s)
  expect(page).not.toContain('Cancel this consultation')
})

it('C1, C3: with a booking the free times are there to look at; when IEC cancels it, both pages and the open page say so', async () => {
  const [a, s] = [await staffBrowser(payload, 'adviser'), await studentBrowser(payload)]
  const [slot, free] = [await newSlot(payload, a.id), await newSlot(payload, a.id, `date_trunc('day', now()) + interval '300 days'`)]
  await s.post('/consultation-slots/book', { slot })
  await w.open(s, '/account/consultations')
  await w.says('cancel yours first')
  const [{ starts_at }] = (await payload.db.pool.query('SELECT starts_at FROM consultation_slots WHERE id = $1', [free])).rows
  expect(w.text()).toContain(new Intl.DateTimeFormat('en-IE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(starts_at))
  expect(w.window.document.querySelector('[name=slot]')).toBeNull() // to look at only
  const asked = vi.fn<(question: string) => boolean>(() => true)
  Object.assign(w.window, { confirm: asked })
  expect((await a.send('POST', '/consultation-slots/cancel-for', { slot, student: s.id })).status).toBe(200)
  refresh.mockClear()
  w.press('Cancel this consultation')
  await w.says(/IEC cancelled your consultation of .* Please book another\./)
  expect(asked.mock.lastCall![0]).toMatch(/cannot take this time back/)
  expect(w.text()).not.toContain('It may have started already')
  expect(refresh).toHaveBeenCalled()
  for (const page of ['/account', '/account/consultations']) expect(await htmlOf(s, page), page).toMatch(/IEC cancelled your consultation of <time.*<\/time>\. Please book another\./s)
  await s.post('/consultation-slots/book', { slot: free })
  for (const page of ['/account', '/account/consultations']) expect(await htmlOf(s, page), page).not.toContain('IEC cancelled')
})

it('F3: a phone number that is none is refused at its box and by the server; an old one stops no other box', async () => {
  const s = await studentBrowser(payload)
  const stored = async () => (await payload.db.pool.query('SELECT phone, country FROM accounts WHERE id = $1', [s.id])).rows[0]
  await w.open(s, '/account/profile')
  w.fill({ phone: 'call me maybe' })
  w.press('Save')
  await w.says('Enter a phone number of 7 to 15 digits')
  expect(w.sent).toEqual([])
  expect(w.$('[name=phone]').getAttribute('aria-invalid')).toBe('true')
  const refused = await s.send('PATCH', `/accounts/${s.id}`, { phone: 'call me maybe' })
  expect([refused.status, JSON.stringify(refused.body)]).toEqual([400, expect.stringContaining('7 to 15 digits')])
  await payload.db.pool.query(`UPDATE accounts SET phone = 'call me maybe' WHERE id = $1`, [s.id])
  expect((await s.send('PATCH', `/accounts/${s.id}`, { country: 'Nepal' })).status).toBe(200)
  expect(await stored()).toEqual({ phone: 'call me maybe', country: 'Nepal' })
  expect((await s.send('PATCH', `/accounts/${s.id}`, { phone: '12' })).status).toBe(400)
  for (const phone of ['+353 1 234 5678', '']) expect((await s.send('PATCH', `/accounts/${s.id}`, { phone })).status, phone).toBe(200)
})

it('F4: the test is chosen from the list, or typed for "Another test"; what does not fit is said at its box', async () => {
  const s = await studentBrowser(payload)
  const { id } = await s.post('/applications/start', { offering: (await oneIntake()).offering })
  const answers = async () => (await payload.db.pool.query('SELECT answers FROM applications WHERE id = $1', [id])).rows[0].answers
  const box = (name: string) => w.$<HTMLInputElement>(`[name=${name}]`)
  const page = `/account/applications/${id}`
  const invalid = () => [...w.window.document.querySelectorAll('[aria-invalid=true]')].map((e) => e.getAttribute('name'))
  await w.open(s, page)
  expect([...w.window.document.querySelectorAll('[name=englishTestName] option')]).toHaveLength(15)
  w.fill({ englishTest: 'taken', englishTestName: 'IELTS Academic', englishTestScore: 'B2', nationality: '12345' })
  w.press('Save')
  await vi.waitFor(() => expect(invalid()).toEqual(['nationality', 'englishTestScore']))
  w.fill({ englishTestName: 'other', nationality: 'Nepali' })
  w.press('Save')
  await vi.waitFor(() => expect(invalid()).toEqual(['englishTestOther']))
  expect(w.sent).toEqual([])
  w.fill({ englishTestOther: 'Linguaskill' })
  w.press('Save')
  await w.says('Your answers are saved.')
  expect(await answers()).toEqual({ englishTest: 'taken', englishTestName: 'Linguaskill', englishTestScore: 'B2', nationality: 'Nepali' })
  await w.open(s, page)
  expect([box('englishTestName').value, box('englishTestOther').value]).toEqual(['other', 'Linguaskill'])
  w.fill({ englishTestName: 'PTE Academic', englishTestScore: '60' })
  w.press('Save')
  await vi.waitFor(() => expect(invalid()).toEqual(['englishTestOther'])) // two names
  w.fill({ englishTestOther: '' })
  w.press('Save')
  await w.says('Your answers are saved.')
  expect(await answers()).toMatchObject({ englishTestName: 'PTE Academic', englishTestScore: '60' })
  // Typed before there was a list.
  await payload.db.pool.query(`UPDATE applications SET answers = answers || '{"englishTestName": "ielts academic", "englishTestScore": "hello"}' WHERE id = $1`, [id])
  await w.open(s, page)
  expect([box('englishTestName').value, box('englishTestOther').value]).toEqual(['IELTS Academic', ''])
  w.fill({ note: 'New' })
  w.press('Save')
  await w.says('Your answers are saved.')
  expect(await answers()).toMatchObject({ englishTestName: 'ielts academic', englishTestScore: 'hello', note: 'New' })
  w.press('Save and send to IEC')
  await w.says('is not sent')
  expect(invalid()).toContain('englishTestScore')
})

it('older messages: opening the newest page marks the unseen ones beyond its 50 as read too', async () => {
  const s = await studentBrowser(payload)
  const { id: staff } = await staffBrowser(payload, 'adviser')
  await payload.db.pool.query(
    `INSERT INTO messages (student_id, sender_user_id, body, created_at) SELECT $1, $2, 'number-' || g || '.', now() - g * interval '1 minute' FROM generate_series(1, 60) g`,
    [s.id, staff],
  )
  expect(await htmlOf(s, '/account')).toContain('You have 50 or more unread messages.')
  await w.open(s, '/account/messages')
  await vi.waitFor(() => expect(w.sent).toEqual(['POST /messages/read']))
  expect(w.text()).toContain('number-50.')
  expect(w.text()).not.toContain('number-51.')
  const older = [...w.window.document.querySelectorAll('a')].find((a) => a.textContent === 'Older messages')!.getAttribute('href')!
  expect(await htmlOf(s, older)).toMatch(/number-51\..*number-60\./s)
  expect(await htmlOf(s, older)).not.toContain('number-50.')
  await vi.waitFor(async () => expect(await htmlOf(s, '/account')).toContain('You have no unread messages.'), 10_000)
  // The student's own message is never called unread.
  await s.post('/messages/send', { body: 'mine' })
  expect(await htmlOf(s, '/account')).toContain('You have no unread messages.')
  expect(await htmlOf(s, '/account/messages')).not.toContain('<em>')
})
