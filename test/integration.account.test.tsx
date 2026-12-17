import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { a11yProblems } from './a11y'
import { ask, htmlOf, openWindow, studentBrowser } from './accountPages.helpers'
import { fakeMail, newEmail, PASSWORD, row, settle, tokenIn, waiting } from './accounts.helpers'
import { ANSWERS, staffBrowser } from './applications.helpers'
import { op, publish, rich } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { newSlot } from './portal.helpers'
import { CoursePage, document, GuidePage, HomePage, ScholarshipsPage, seed } from './public.helpers'
import { getCourse } from '../src/site/data'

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
  expect(w.window.document.activeElement).toBe(open)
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
    expect(w.window.localStorage.length).toBe(0) // used once
    expect((await ask(me, wanted)).status).toBe(200)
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
      await payload.delete({ collection: 'pages', id: draft.id as string })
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

it('sign-up says the same for an address that has an account', async () => {
  const { email } = await studentBrowser(payload)
  const says: (string | null)[] = []
  for (const address of [email, newEmail()]) {
    await w.open(new Browser(), '/account/sign-up')
    w.fill({ name: 'A', email: address, dateOfBirth: '2000-01-31', password: PASSWORD, privacyNotice: true, marketingConsent: true })
    w.press('Create account')
    await w.says('Check your email')
    says.push(w.text())
  }
  expect(says[0]).toBe(says[1])
  expect(w.window.document.activeElement!.textContent).toContain('Check your email') // read out
})

it('an error is tied to its field; what was typed stays, the password does not', async () => {
  await w.open(new Browser(), '/account/sign-up')
  w.fill({ name: 'Young One', email: newEmail(), dateOfBirth: '2020-01-31', password: PASSWORD, privacyNotice: true })
  w.press('Create account')
  await w.says('You must be 18 or older to have an account.')
  const field = w.$<HTMLInputElement>('[name=dateOfBirth]')
  const described = field.getAttribute('aria-describedby')!.split(' ').map((id) => w.window.document.getElementById(id)!.textContent)
  expect(described.join()).toContain('You must be 18 or older to have an account.')
  expect(field.getAttribute('aria-invalid')).toBe('true')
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
    await w.says('After 5 wrong tries, sign-in pauses for 10 minutes.')
    expect(w.$('[role=alert]').textContent).toContain('Have you confirmed your email? Send the link again')
    expect(w.$('[role=alert] a').getAttribute('href')).toBe('/account/confirm')
    expect(w.$<HTMLInputElement>('[name=email]').value).toBe(address)
  }
})

it('links asked for by email say the same for everyone', async () => {
  for (const [page, button, sent] of [['/account/confirm', 'Send the link again', 'Please check your inbox'], ['/account/forgot-password', 'Send the link', 'Please check your inbox']]) {
    await w.open(new Browser(), page)
    w.fill({ email: newEmail() })
    w.press(button)
    await w.says(sent)
  }
})

it('when the session has ended: typed text is kept and the loss is told, otherwise straight to sign-in and back', async () => {
  const s = await studentBrowser(payload)
  await w.open(s, '/account/messages')
  s.jar.clear()
  w.fill({ body: 'a long story' })
  w.press('Send')
  await w.says('What you typed here is lost when you leave this page')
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
  w.fill({ name: 'New Name', phone: '+353 1 000', country: 'Example', levelWanted: 'master', intakeWanted: 'September 2027', marketingConsent: true })
  w.press('Save')
  await w.says('Saved.')
  expect(await row(payload, s.email)).toMatchObject({ name: 'New Name', phone: '+353 1 000', country: 'Example', level_wanted: 'master', intake_wanted: 'September 2027', marketing_consent: true })
  await w.open(s, '/account/profile')
  expect(w.$<HTMLInputElement>('[name=country]').value).toBe('Example')
  w.fill({ levelWanted: '', marketingConsent: false })
  w.press('Save')
  await w.says('Saved.')
  expect(await row(payload, s.email)).toMatchObject({ level_wanted: null, marketing_consent: false })

  await w.open(s, '/account/profile')
  const form = (button: string) => `form:nth-of-type(${[...w.window.document.querySelectorAll('form')].findIndex((f) => f.textContent!.includes(button)) + 1})`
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

it('older messages, and only what was shown is marked as read', async () => {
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
  await vi.waitFor(async () => expect(await htmlOf(s, '/account')).toContain('You have no unread messages.'))
  // The student's own message is never called unread.
  await s.post('/messages/send', { body: 'mine' })
  expect(await htmlOf(s, '/account')).toContain('You have no unread messages.')
  expect(await htmlOf(s, '/account/messages')).not.toContain('<em>')
})
