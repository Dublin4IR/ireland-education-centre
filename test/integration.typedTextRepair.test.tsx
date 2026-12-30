import type { Payload } from 'payload'
import type { ReactNode } from 'react'
import { hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ask, openWindow, studentBrowser } from './accountPages.helpers'
import { fakeMail, waiting } from './accounts.helpers'
import { ANSWERS, offering, staffBrowser } from './applications.helpers'
import { payloadInstance, staff } from './helpers'
import { Browser, PASSWORD } from './http'
import { MessagesView } from '../src/components/MessagesView'
import { hereOn, signedIn, signedOut } from '../src/typed'
import { lost, wait } from './typedText.helpers'

// What a browser test found after integration.typedText.test.tsx was written: a page read again in place for somebody else,
// typing before the scripts are ready, and an answer that is lost once the work was done.
const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let w: Awaited<ReturnType<typeof openWindow>>
let reload: ReturnType<typeof vi.fn<() => void>>
let early: Root | undefined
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
beforeEach(async () => {
  waiting.length = 0
  refresh.mockReset()
  w = await openWindow()
  w.window.location.reload = reload = vi.fn()
})
afterEach(async () => {
  early?.unmount()
  early = undefined
  await w.close()
})

type Person = Awaited<ReturnType<typeof studentBrowser>>
type Staff = Awaited<ReturnType<typeof staffBrowser>>
const box = (name: string) => w.$<HTMLTextAreaElement>(`[name=${name}]`)
const replyPage = (as: Staff, student: string) => MessagesView({ payload, user: staff(as.id, 'adviser'), searchParams: { student } } as never)
const openReply = (as: Staff, student: string) => w.show(as, `/admin/collections/messages?student=${student}`, () => replyPage(as, student))
// The browser of `a` is signed in as `b` from now on, as after a sign-in in another tab.
const signedInAs = (a: Person, b: Person) => {
  a.jar.clear()
  for (const [name, value] of b.jar) a.jar.set(name, value)
}
// Somebody signs in (or out) in another tab of the same browser: it changes the mark, and the browser tells this tab.
const otherTab = async (id: string | null) => {
  const kept = w.window.sessionStorage.getItem('iec-typed') // each tab has its own
  if (id) signedIn(id, Date.now())
  else signedOut()
  if (kept) w.window.sessionStorage.setItem('iec-typed', kept)
  w.window.dispatchEvent(new w.window.Event('storage'))
  await wait(50)
}
// The page as the server sends it, `type` before the scripts are there, then the scripts.
const typedEarly = async (page: ReactNode, type: () => void) => {
  w.window.document.body.innerHTML = `<div>${renderToString(page)}</div>`
  type()
  const errors: unknown[] = []
  early = hydrateRoot(w.$('div'), page, { onRecoverableError: (e) => void errors.push(e) })
  await wait(50)
  expect(errors).toEqual([])
}

describe('a page of one person never keeps the text of another', () => {
  let a: Person
  let b: Person
  beforeEach(async () => void ([a, b] = [await studentBrowser(payload), await studentBrowser(payload, { name: 'Second Person' })]))

  it('read again in place as somebody else: it is loaded anew without a question, and nothing typed meanwhile is kept', async () => {
    await w.open(a, '/account/profile')
    refresh.mockImplementation(() => void w.redraw('/account/profile'))
    signedInAs(a, b)
    w.press('Save')
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    w.fill({ phone: 'typed-by-b' })
    await wait()
    expect(w.stored()).not.toContain('typed-by-b')
    expect(w.asks()).toBe(false)
  })

  it('read again in place as the same person: nothing is loaded, and the text stays', async () => {
    await w.open(a, '/account/profile')
    w.fill({ phone: 'typed-by-a' })
    await w.redraw('/account/profile')
    expect(reload).not.toHaveBeenCalled()
    expect(box('phone').value).toBe('typed-by-a')
    expect(w.stored()).toContain('typed-by-a')
  })

  it('somebody else signs in in another tab: a page with nothing typed is loaded anew', async () => {
    await w.open(a, '/account/profile')
    await otherTab(a.id)
    expect(reload).not.toHaveBeenCalled()
    await otherTab(b.id)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('with something typed the page and what was kept stay, and what is typed from then on is not kept', async () => {
    await w.open(a, '/account/profile')
    w.fill({ phone: 'typed-by-a' })
    await otherTab(b.id)
    expect(reload).not.toHaveBeenCalled()
    w.fill({ country: 'typed-by-b' })
    await wait()
    expect(box('phone').value).toBe('typed-by-a')
    expect(w.stored()).toContain('typed-by-a')
    expect(w.stored()).not.toContain('typed-by-b')
    await otherTab(a.id) // back again: closed for good, or the words of B would be taken for those of A
    w.fill({ phone: 'typed-by-a-again' })
    await wait()
    expect(w.stored()).not.toContain('typed-by-a-again')
    expect(w.stored()).toContain('typed-by-a')
  })

  it.each([
    ['/account/messages', 'body', 'Send'],
    ['/account/profile', 'country', 'Save'],
    ['application', 'note', 'Save'],
  ])('%s, once A, B and A were here: no typing, no sending, words that say so; after a reload the text of A is there and goes out', async (path, name, save) => {
    const page = path === 'application' ? `/account/applications/${(await a.post('/applications/start', { offering: await offering(payload) })).id}` : path
    await w.open(a, page)
    w.fill({ [name]: 'typed-by-a' })
    await otherTab(b.id)
    expect(box(name).readOnly).toBe(true)
    expect(w.$('[role=alert]').textContent).toMatch(/somebody else has signed in.*copy what you typed.*reload/i)
    w.fill({ [name]: 'typed-by-b' })
    await otherTab(a.id) // the server would take it now
    expect(box(name).readOnly).toBe(true)
    w.sent.length = 0
    w.press(save)
    await wait(100)
    expect(w.sent.filter((call) => !call.startsWith('GET'))).toEqual([])
    await a.send('POST', '/accounts/login', { email: a.email, password: PASSWORD }) // as A did to be back
    signedIn(a.id)
    await w.open(a, page)
    await vi.waitFor(() => expect(box(name).value).toBe('typed-by-a'))
    expect(box(name).readOnly).toBe(false)
    w.press(save)
    await vi.waitFor(() => expect(w.sent.some((call) => !call.startsWith('GET'))).toBe(true))
  })

  it('the server says the page was made for somebody else, and no mark says so: closed for good, also when its owner is back', async () => {
    await w.open(a, '/account/messages')
    w.fill({ body: 'typed-by-b' })
    w.window.localStorage.clear()
    const jar = new Map(a.jar)
    signedInAs(a, b)
    w.press('Send')
    await w.says('This was not saved')
    a.jar.clear()
    for (const [name, value] of jar) a.jar.set(name, value)
    w.sent.length = 0
    w.press('Send')
    await wait()
    expect(w.sent).toEqual([])
    expect(box('body').readOnly).toBe(true)
  })

  // F2: a filter of the network, the storage or a rule of Payload.
  it.each([
    ['a page of a filter', () => new Response('<h1>Blocked</h1>', { status: 403 }), /did not work/],
    ['words of something else', () => Response.json({ errors: [{ message: 'You are not allowed to do that.' }] }, { status: 403 }), /not allowed to do that/],
  ])('a 403 that is not our own answer (%s): the page stays open with its text, and says that it did not work', async (_, answer, says) => {
    await w.open(a, '/account/messages')
    w.fill({ body: 'typed-by-a' })
    w.answerWith(async () => answer())
    w.press('Send')
    await w.says(says)
    expect(w.text()).not.toMatch(/somebody else|reload this page/i)
    expect(box('body').value).toBe('typed-by-a')
    expect(box('body').readOnly).toBe(false)
    w.press('Send')
    await w.says('Your message was sent.')
  })

  it('a sign-in that worked, but its answer was cut: the open pages of the one before are closed all the same', async () => {
    const before = signedIn(a.id, 1)
    await w.open(new Browser(), '/account/sign-in')
    w.answerWith(async () => new Response('{"user":{"id', { status: 200 }))
    w.fill({ email: 'b@test.invalid', password: 'x' })
    w.press('Sign in')
    await w.goes()
    expect(hereOn(before)).toBe('closed')
  })

  it('signed out in another tab: the boxes take no typing until the same person is back, and then all goes on', async () => {
    await w.open(a, '/account/profile')
    w.fill({ phone: '+353 1 555 0100' })
    await otherTab(null)
    expect(box('phone').readOnly).toBe(true)
    expect(w.$('[role=alert]').textContent).toMatch(/you signed out/i)
    expect(w.$('[role=alert] a').getAttribute('href')).toBe('/account/sign-in?next=%2Faccount%2Fprofile')
    w.fill({ country: 'typed-by-x' })
    expect(w.stored()).not.toContain('typed-by-x')
    w.fill({ country: '' })
    await otherTab(a.id)
    expect(box('phone').readOnly).toBe(false)
    expect(w.window.document.querySelector('[role=alert]')?.textContent ?? '').toBe('')
    w.press('Save')
    await w.says('Saved.')
    expect(reload).not.toHaveBeenCalled()
  })

  it('a page with nothing typed is loaded anew when its person signs out in another tab', async () => {
    await w.open(a, '/account/messages')
    await otherTab(null)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('the event was missed: the next key shows it, and neither the key nor the press counts', async () => {
    await w.open(a, '/account/messages')
    w.fill({ body: 'typed-by-a' })
    signedIn(b.id, Date.now()) // and no event
    signedIn(a.id, Date.now() + 1)
    w.sent.length = 0
    w.press('Send')
    await wait(100)
    expect(w.sent.filter((call) => !call.startsWith('GET'))).toEqual([])
    w.fill({ body: 'typed-by-b' })
    await wait()
    expect(w.stored()).not.toContain('typed-by-b')
    expect(box('body').readOnly).toBe(true)
  })

  it('a page made before B came starts late: loaded anew at once, nothing of it kept and no question', async () => {
    const { page } = await ask(a, '/account/messages')
    for (const last of [b, a]) {
      signedIn(b.id, Date.now() + 10)
      if (last === a) signedIn(a.id, Date.now() + 20) // A is back already: what stands in the box may still be from B
      reload.mockClear()
      w.window.document.body.innerHTML = `<div>${renderToString(page)}</div>`
      box('body').value = 'typed-by-b'
      const errors: unknown[] = []
      early = hydrateRoot(w.$('div'), page, { onRecoverableError: (e) => void errors.push(e) })
      await wait(50)
      expect(errors).toEqual([])
      expect(reload).toHaveBeenCalledTimes(1)
      expect(w.asks()).toBe(false)
      expect(w.stored()).not.toContain('typed-by-b')
      early.unmount()
      early = undefined
      w.window.sessionStorage.clear()
    }
  })

  it('every page of somebody who is signed in brings the time of the login, a company page too', async () => {
    const company = await studentBrowser(payload, { kind: 'company' })
    for (const [who, pages] of [[a, ['/account', '/account/profile']], [company, ['/account/company', '/account/company/settings', '/account/company/members']]] as const) {
      for (const address of pages) {
        w.window.localStorage.clear()
        const seen = await ask(who, address)
        if (!seen.page) continue // members: only with a company
        await w.open(who, address)
        const mark = JSON.parse(w.window.localStorage.getItem('iec-here')!)
        expect(mark.who, address).toBe(who.id)
        expect(Math.abs(Date.now() - mark.since), address).toBeLessThan(60_000)
      }
    }
  })
})

describe('the staff reply', () => {
  let ann: Staff
  let ben: Staff
  let s: Person
  beforeAll(async () => void ([ann, ben] = [await staffBrowser(payload, 'adviser'), await staffBrowser(payload, 'adviser')]))
  beforeEach(async () => {
    s = await studentBrowser(payload)
    await s.post('/messages/send', { body: 'A question' })
  })
  const replies = async () => (await payload.db.pool.query('SELECT body, sender_user_id AS by FROM messages WHERE student_id = $1 AND sender_user_id IS NOT NULL', [s.id])).rows

  it('a page made for one member of staff sends nothing in the name of another', async () => {
    await openReply(ann, s.id)
    w.fill({ body: 'typed by Ann' })
    const jar = new Map(ann.jar)
    try {
      ann.jar.clear()
      for (const [name, value] of ben.jar) ann.jar.set(name, value)
      w.press('Send')
      await w.says(/made for somebody else/i)
      expect(await replies()).toEqual([])
      expect(box('body').value).toBe('typed by Ann')
    } finally {
      ann.jar = jar
    }
    w.press('Send')
    await w.says('Sent.')
    expect(await replies()).toEqual([{ body: 'typed by Ann', by: ann.id }])
  })

  it.each([[''], ['x'], [null], [5]])('the name on the page only ever refuses: %j', async (as) => {
    expect((await ann.send('POST', '/messages/reply', { student: s.id, body: 'x', as })).status).toBe(403)
    expect(await replies()).toEqual([])
  })

  it('once somebody else is seen in another tab, what is typed is not kept', async () => {
    await openReply(ann, s.id)
    w.fill({ body: 'typed-by-ann' })
    await otherTab(ben.id)
    w.fill({ body: 'typed-by-ben' })
    expect(w.stored()).toContain('typed-by-ann')
    expect(w.stored()).not.toContain('typed-by-ben')
    await otherTab(ann.id) // back again: closed for good
    expect(box('body').readOnly).toBe(true)
    await w.says(/somebody else has signed in/i)
    w.sent.length = 0
    w.press('Send')
    await wait(100)
    expect(w.sent).toEqual([])
    expect(reload).not.toHaveBeenCalled()
    await openReply(ann, s.id)
    await vi.waitFor(() => expect(box('body').value).toBe('typed-by-ann'))
    w.press('Send')
    await w.says('Sent.')
    expect(await replies()).toEqual([{ body: 'typed-by-ann', by: ann.id }])
  })

  it('with nothing typed it is loaded anew once somebody else is seen', async () => {
    await openReply(ann, s.id)
    await otherTab(ben.id)
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('the browser is told not to put an earlier text back by itself', async () => {
    await openReply(ann, s.id)
    expect(box('body').getAttribute('autocomplete')).toBe('off')
  })

  it('typed before the scripts are ready is kept from then on', async () => {
    await typedEarly(await replyPage(ann, s.id), () => void (box('body').value = 'typed early'))
    expect(box('body').value).toBe('typed early')
    expect(w.stored()).toContain('typed early')
  })

  it('sent, but the answer was lost: not put back; another text is, and the words promise nothing', async () => {
    await openReply(ann, s.id)
    const body = ' two\nlines '
    w.fill({ body })
    w.answerAt(/\/messages\/reply$/, async () => {
      await ann.send('POST', '/messages/reply', { student: s.id, body })
      return lost()
    })
    w.press('Send')
    await w.says(/no answer/i)
    expect(w.stored()).toContain('two')
    await openReply(ann, s.id)
    await wait()
    expect(box('body').value).toBe('')
    expect(w.text()).not.toContain('in the box again')
    expect(w.stored()).not.toContain('two')
    w.fill({ body: 'not sent' })
    await openReply(ann, s.id)
    await w.says(/in the box again.*look at the messages.*may have been sent/is)
    expect(box('body').value).toBe('not sent')
  })

  it('two presses in one instant send once', async () => {
    await openReply(ann, s.id)
    w.fill({ body: 'once' })
    w.press('Send')
    w.press('Send')
    await w.says('Sent.')
    await wait(100)
    expect(w.sent.filter((call) => call.endsWith('/messages/reply'))).toHaveLength(1)
  })
})

describe('the student', () => {
  let s: Person
  beforeEach(async () => void (s = await studentBrowser(payload)))
  const draft = async (answers: object) => {
    const { id } = await s.post('/applications/start', { offering: await offering(payload) })
    await s.post(`/applications/${id}/answers`, { answers })
    return `/account/applications/${id}`
  }

  it('a message typed before the scripts are ready is kept from then on, and is not called an old one', async () => {
    await typedEarly((await ask(s, '/account/messages')).page, () => void (box('body').value = 'typed early'))
    expect(w.stored()).toContain('typed early')
    expect(w.text()).not.toContain('in the box again')
    await w.open(s, '/account/messages')
    await vi.waitFor(() => expect(box('body').value).toBe('typed early'))
  })

  it('an application: the same for an empty box; a big box with a saved answer takes no typing until it is ready', async () => {
    const page = (await ask(s, await draft({ ...ANSWERS, workExperience: 'Stored', note: '' }))).page
    await typedEarly(page, () => {
      expect([box('workExperience').readOnly, box('note').readOnly, box('nationality').readOnly]).toEqual([true, false, false])
      box('note').value = 'typed early'
    })
    expect([box('workExperience').readOnly, box('workExperience').value, box('note').value]).toEqual([false, 'Stored', 'typed early'])
    expect(w.stored()).toContain('typed early')
  })

  it('opening the page again does not make a kept text younger', async () => {
    await w.open(s, '/account/messages')
    w.fill({ body: 'typed' })
    const before = w.stored()
    await wait(5)
    await w.open(s, '/account/messages')
    await vi.waitFor(() => expect(box('body').value).toBe('typed'))
    expect(w.stored()).toBe(before)
  })

  it('a message that was sent, but the answer was lost: not put back; another one is, and the words promise nothing', async () => {
    await w.open(s, '/account/messages')
    const body = ' two\nlines '
    w.fill({ body })
    w.answerAt(/\/messages\/send$/, async () => {
      await s.send('POST', '/messages/send', { body })
      return lost()
    })
    w.press('Send')
    await w.says(/may have been done/i)
    await w.open(s, '/account/messages')
    await wait()
    expect(box('body').value).toBe('')
    expect(w.text()).not.toContain('in the box again')
    expect(w.stored()).not.toContain('two')
    w.fill({ body: 'not sent' })
    await w.open(s, '/account/messages')
    await w.says(/in the box again.*look at the messages.*may have been sent/is)
    expect(box('body').value).toBe('not sent')
  })

  it('while an application is being sent its boxes take no typing, and after a refusal they do again', async () => {
    await w.open(s, await draft(ANSWERS))
    let answer!: (res: Response) => void
    w.answerAt(/\/send$/, () => new Promise((done) => (answer = done)))
    const locked = () => Boolean(box('note').closest('[inert]'))
    expect(locked()).toBe(false)
    w.press('Save and send to IEC')
    await vi.waitFor(() => expect(answer).toBeTruthy())
    expect(locked()).toBe(true)
    answer(Response.json({ errors: [{ message: 'Not now.' }] }, { status: 409 }))
    await w.says('Not now.')
    expect(locked()).toBe(false)
  })
})
