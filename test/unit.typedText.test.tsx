import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAnswers } from '../src/applications/answers'
import { LeadsPrivacyForm } from '../src/components/LeadsPrivacyForm'
import { messageError } from '../src/messages/messages'
import { countAt, lost, newTab, refusal, spoken, wait, wordsAt, type Page } from './typedText.helpers'

// S3 to S6: what a student types, in a fake browser tab with a fake server. The same with the real pages and the real
// server: integration.typedText.test.tsx.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }))

let tab: ReturnType<typeof newTab>
beforeEach(() => void (tab = newTab()))
afterEach(async () => {
  vi.useRealTimers()
  await tab.close()
})

const SECRET = 'typed-by-student-a'
const NOT_SAVED = /not (been )?(yet )?(saved|sent)/i
const HOUR = 3600_000

const application = (id = 'app-1', answers: object = {}): Page => {
  const ApplicationPage: Page = (m) => (
    <>
      <m.AnswersForm id={id} answers={answers} />
      <m.DeleteDraftForm id={id} />
    </>
  )
  return ApplicationPage
}
const messages: Page = (m) => <m.MessageForm max={5000} />
const PROFILE = { id: 'student-a', name: 'Stored Name', phone: '1', country: 'Stored', levelWanted: '', intakeWanted: '', marketingConsent: false }
const profile = (more: Partial<typeof PROFILE> = {}): Page => {
  const ProfilePage: Page = (m) => (
    <>
      <m.ProfileForm {...PROFILE} {...more} />
      <m.EmailForm />
      <m.PasswordForm />
      <m.SignOut />
      <m.SignOut everywhere />
      <m.DownloadForm />
      <m.DeleteAccountForm />
    </>
  )
  return ProfilePage
}
// The page, a box on it, and the button that saves.
const PLACES: [string, () => Page, string, string][] = [
  ['the message', () => messages, 'body', 'Send'],
  ['an answer', () => application(), 'workExperience', 'Save'],
  ['a short answer', () => application(), 'nationality', 'Save'],
  ['the profile', () => profile(), 'country', 'Save'],
]
const enterPassword = () => tab.type({ currentPassword: 'a-password-of-mine-1' }, 3) // the box of "Delete my account"
// Ways to end it on the profile page.
const ENDS: [string, () => Promise<void>][] = [
  ['signing out', () => tab.press('Sign out')],
  ['signing out everywhere', () => tab.press('Sign out on all devices')],
  ['deleting the account', async () => {
    await enterPassword()
    await tab.press('Delete my account')
  }],
]
const FAILS: [string, () => Response | Promise<Response>][] = [
  ['no answer', lost],
  ['a server error', () => refusal(500)],
  ['a refusal', () => refusal(409, 'Not now.')],
]

describe('S4: typed text survives', () => {
  it.each(PLACES)('%s is there again after a reload, with a line that it is not saved, and is sent then', async (_, page, name, save) => {
    await tab.load(page())
    expect(tab.text()).not.toMatch(NOT_SAVED)
    await tab.type({ [name]: SECRET })
    await tab.load(page())
    expect(tab.box(name).value).toBe(SECRET)
    expect(tab.text()).toMatch(NOT_SAVED)
    expect(tab.asks()).toBe(true)
    await tab.press(save)
    expect(JSON.stringify(tab.calls.map((c) => c.body))).toContain(SECRET)
    expect(tab.text()).not.toMatch(NOT_SAVED)
    expect(tab.asks()).toBe(false)
  })

  it('also after another page in between, each text in its own place', async () => {
    await tab.load(messages)
    await tab.type({ body: SECRET })
    await tab.load(application('app-1'))
    expect(tab.text()).not.toMatch(NOT_SAVED)
    await tab.type({ note: 'for the first' })
    await tab.load(application('app-2'))
    expect(tab.box('note').value).toBe('')
    expect(tab.text()).not.toMatch(NOT_SAVED)
    await tab.load(profile())
    expect(tab.text()).not.toMatch(NOT_SAVED)
    await tab.load(application('app-1'))
    expect(tab.box('note').value).toBe('for the first')
    await tab.load(messages)
    expect(tab.box('body').value).toBe(SECRET)
  })

  it('lines, emoji and markup come back exactly as typed, as text', async () => {
    const body = '  two\nlines 😀 <img src=x onerror="x()"> </textarea><script>x()</script> "\'&amp;\\ '
    await tab.load(messages)
    await tab.type({ body })
    await tab.load(messages)
    expect(tab.box('body').value).toBe(body)
    expect(tab.document.querySelector('img, script')).toBeNull()
  })

  it('a choice, a year and an emptied box are kept too, and only what was changed is sent', async () => {
    const page = application('app-1', { nationality: 'Stored', qualification: 'Stored', payment: 'self' })
    await tab.load(page)
    await tab.type({ nationality: '', payment: 'loan', qualificationYear: '2024' })
    await tab.load(page)
    expect([tab.box('nationality').value, tab.box('payment').value, tab.box('qualificationYear').value, tab.box('qualification').value]).toEqual(['', 'loan', '2024', 'Stored'])
    await tab.press('Save')
    const [{ body }] = tab.calls
    const { nationality, ...sent } = body.answers as Record<string, unknown>
    expect(sent).toEqual({ payment: 'loan', qualificationYear: 2024 })
    expect([null, '']).toContain(nationality) // named, so it is cleared
  })

  it('a newer stored answer shows in a box that was not touched, and what was typed stays', async () => {
    await tab.load(application('app-1', { nationality: 'old', note: 'old', payment: 'self' }))
    await tab.type({ nationality: SECRET })
    await tab.load(application('app-1', { nationality: 'old', note: 'newer', payment: 'loan' }))
    expect([tab.box('nationality').value, tab.box('note').value, tab.box('payment').value]).toEqual([SECRET, 'newer', 'loan'])
    await tab.press('Save')
    expect(tab.calls[0].body.answers).toEqual({ nationality: SECRET })
  })

  it('typed and taken back is no change: nothing is kept', async () => {
    const page = application('app-1', { nationality: 'Stored' })
    await tab.load(page)
    await tab.type({ nationality: SECRET })
    await tab.type({ nationality: 'Stored' })
    await tab.load(page)
    expect(tab.box('nationality').value).toBe('Stored')
    expect(tab.text()).not.toMatch(NOT_SAVED)
    expect(tab.asks()).toBe(false)
  })

  it.each(PLACES)('%s is removed once it is saved or sent', async (_, page, name, save) => {
    await tab.load(page())
    await tab.type({ [name]: SECRET })
    expect(tab.stored()).toContain(SECRET)
    await tab.press(save)
    expect(tab.stored()).not.toContain(SECRET)
    await tab.load(page())
    expect(tab.box(name).value).not.toBe(SECRET)
    expect(tab.text()).not.toMatch(NOT_SAVED)
  })

  it.each(FAILS)('%s: the text stays, in the box and after a reload', async (_, how) => {
    await tab.load(messages)
    await tab.type({ body: SECRET })
    tab.answer(how)
    await tab.press('Send')
    expect(tab.box('body').value).toBe(SECRET)
    await tab.load(messages)
    expect(tab.box('body').value).toBe(SECRET)
  })

  it.each([['an answer', () => application(), 'note', 'Save'], ['a message', () => messages, 'body', 'Send']] as const)('%s typed on while the first is on its way is not lost', async (_, page, name, save) => {
    let done!: (res: Response) => void
    tab.answer(() => new Promise((r) => (done = r)))
    await tab.load(page())
    await tab.type({ [name]: 'first' })
    await tab.press(save)
    await tab.type({ [name]: `first and ${SECRET}` })
    done(Response.json({ message: 'Done.' }))
    await wait(50)
    expect(tab.box(name).value).toContain(SECRET)
    expect(tab.asks()).toBe(true)
    await tab.load(page())
    expect(tab.box(name).value).toContain(SECRET)
  })

  it('a page that comes ready from the server is filled again without an error', async () => {
    await tab.load(application(), { fromServer: true })
    await tab.type({ note: SECRET, payment: 'loan' })
    await tab.load(application(), { fromServer: true })
    expect([tab.box('note').value, tab.box('payment').value]).toEqual([SECRET, 'loan'])
    expect(tab.errors).toEqual([])
  })

  it('is kept for a day, not longer', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await tab.load(messages)
    await tab.type({ body: SECRET })
    vi.setSystemTime(Date.now() + 23 * HOUR)
    await tab.load(messages)
    expect(tab.box('body').value).toBe(SECRET)
    await tab.leave()
    vi.setSystemTime(Date.now() + 25 * HOUR)
    await tab.load(messages)
    expect(tab.box('body').value).toBe('')
    expect(tab.text()).not.toMatch(NOT_SAVED)
    expect(tab.stored()).not.toContain(SECRET)
  })
})

describe('S4: only for the same person', () => {
  it.each(PLACES)('%s is never shown or sent for another student, and is gone for good', async (_, page, name, save) => {
    await tab.load(page())
    await tab.type({ [name]: SECRET })
    expect(tab.stored()).toContain(SECRET)
    await tab.load(page(), { as: 'student-b' })
    expect(tab.box(name).value).not.toContain(SECRET)
    expect(tab.text()).not.toMatch(NOT_SAVED)
    expect(tab.asks()).toBe(false)
    expect(tab.stored()).not.toContain(SECRET)
    await tab.press(save)
    expect(JSON.stringify(tab.calls)).not.toContain(SECRET)
    await tab.load(page())
    expect(tab.box(name).value).not.toContain(SECRET)
  })

  it('is gone too when the other student opens a different page', async () => {
    await tab.load(messages)
    await tab.type({ body: SECRET })
    expect(tab.stored()).toContain(SECRET)
    await tab.load(profile(), { as: 'student-b' })
    expect(tab.stored()).not.toContain(SECRET)
  })

  it.each(ENDS)('%s removes all of it at once, on every page', async (_, end) => {
    await tab.load(messages)
    await tab.type({ body: SECRET })
    await tab.load(application())
    await tab.type({ note: SECRET })
    await tab.load(profile())
    await tab.type({ country: SECRET })
    expect(tab.stored().split(SECRET).length).toBeGreaterThan(3)
    await end()
    expect(tab.assign).toHaveBeenCalled()
    expect(tab.stored()).not.toContain(SECRET) // also not written again while the page goes away
    await tab.load(messages)
    expect(tab.box('body').value).toBe('')
  })

  it.each(ENDS)('%s that fails removes nothing', async (_, end) => {
    await tab.load(messages)
    await tab.type({ body: SECRET })
    await tab.load(profile())
    tab.answer(lost)
    await end()
    expect(tab.assign).not.toHaveBeenCalled()
    await tab.load(messages)
    expect(tab.box('body').value).toBe(SECRET)
  })

  it('deleting a draft application removes its answers and nothing else', async () => {
    await tab.load(messages)
    await tab.type({ body: 'a message' })
    await tab.load(application('app-2'))
    await tab.type({ note: 'the other one' })
    await tab.load(application('app-1'))
    await tab.type({ note: SECRET })
    tab.answer(() => refusal(500))
    await tab.press('Delete this application')
    expect(tab.stored()).toContain(SECRET)
    tab.answer(() => Response.json({ message: 'Done.' }))
    await tab.press('Delete this application')
    expect(tab.assign).toHaveBeenCalled()
    expect(tab.stored()).not.toContain(SECRET)
    await tab.load(application('app-2'))
    expect(tab.box('note').value).toBe('the other one')
    await tab.load(messages)
    expect(tab.box('body').value).toBe('a message')
  })
})

describe('S4: what is never kept', () => {
  it('no password, no tick and no file, whatever is typed next to them', async () => {
    const password = 'a-password-of-mine-1'
    const passwords = async () => {
      for (const box of tab.document.querySelectorAll<HTMLInputElement>('[type=password]')) tab.enter(box, password)
      await wait()
    }
    await tab.load(profile())
    await tab.type({ phone: '+353 1 555 0100', marketingConsent: true })
    await passwords()
    expect(tab.stored()).not.toContain(password)
    await tab.load(profile())
    expect(tab.box('phone').value).toBe('+353 1 555 0100') // so something was kept
    expect((tab.box('marketingConsent') as HTMLInputElement).checked).toBe(false)
    for (const box of tab.document.querySelectorAll<HTMLInputElement>('[type=password]')) expect(box.value).toBe('')
  })

  it.each<[string, Page]>([
    ['sign-up', (m) => <m.SignUpForm next="/account" />],
    ['sign-in', (m) => <m.SignInForm next="/account" />],
    ['confirm', (m) => <m.ConfirmForm token="t" />],
    ['a new password by link', (m) => <m.ResetForm token="t" />],
    ['confirm a new address', (m) => <m.ConfirmEmailForm token="t" />],
  ])('%s: no password and no tick', async (_, page) => {
    await tab.load(page)
    await tab.type({ password: 'a-password-of-mine-1' })
    for (const tick of tab.document.querySelectorAll<HTMLInputElement>('[type=checkbox]')) tick.click()
    expect(tab.stored()).not.toContain('a-password-of-mine-1')
    await tab.load(page)
    expect(tab.box('password').value).toBe('')
    expect(tab.document.querySelector('[type=checkbox]:checked')).toBeNull()
  })

  it('a chosen file, or its name', async () => {
    const page: Page = (m) => <m.UploadForm applications={[{ id: 'app-1', title: 'One' }]} canProve={false} />
    await tab.load(page)
    Object.defineProperty(tab.box('file'), 'files', { value: [new File(['%PDF-secret'], 'passport-of-ayesha.pdf', { type: 'application/pdf' })] })
    tab.box('file').dispatchEvent(new Event('change', { bubbles: true }))
    await wait()
    expect(tab.stored()).not.toMatch(/ayesha|PDF-secret/)
  })

  it('an address on the staff privacy screen', async () => {
    const page: Page = (m) => (
      <>
        <m.MessageForm max={5000} />
        <LeadsPrivacyForm />
      </>
    )
    await tab.load(page)
    const box = tab.$<HTMLInputElement>('#privacy-email')
    tab.enter(box, 'a.person@test.invalid')
    await wait()
    expect(box.value).toBe('a.person@test.invalid')
    expect(tab.stored()).not.toContain('a.person')
  })

  it('nothing is kept for the whole browser, only for this tab', async () => {
    for (const [, page, name] of PLACES) {
      await tab.load(page())
      await tab.type({ [name]: SECRET })
      tab.stored()
      expect(tab.storedForSite()).not.toContain(SECRET)
    }
  })
})

describe('S4: a browser that keeps nothing, or rubbish', () => {
  const denied = () => {
    throw new Error('denied')
  }
  const failing = (...names: string[]) => (real: Storage) =>
    new Proxy(real, { get: (target, name) => (names.includes(String(name)) ? denied : typeof Reflect.get(target, name) === 'function' ? Reflect.get(target, name).bind(target) : Reflect.get(target, name)) })
  const BROKEN: [string, (real: Storage) => Storage][] = [
    ['switched off', () => new Proxy({} as Storage, { get: denied, set: denied, has: denied, ownKeys: denied })],
    ['not there', () => null as unknown as Storage],
    ['full', failing('setItem')],
    ['unreadable', failing('getItem', 'key', 'length')],
    ['fixed', failing('setItem', 'removeItem', 'clear')],
  ]
  it.each(BROKEN)('storage %s: every form works as before', async (_, how) => {
    tab.breakStorage(how)
    for (const [, page, name, save] of PLACES) {
      await tab.load(page())
      await tab.type({ [name]: SECRET })
      await tab.press(save)
      expect(JSON.stringify(tab.calls.at(-1)?.body)).toContain(SECRET)
      expect(tab.asks()).toBe(false)
    }
    await tab.load(profile())
    await tab.press('Sign out')
    expect(tab.assign).toHaveBeenCalledWith('/account/sign-in?done=signed-out')
    await tab.load(application())
    await tab.press('Delete this application')
    expect(tab.assign).toHaveBeenCalledWith('/account/applications?done=draft-deleted')
    expect(tab.errors).toEqual([])
  })

  const RUBBISH: [string, (value: string) => string][] = [
    ['an empty text', () => ''],
    ['half of it', (v) => v.slice(0, v.length / 2)],
    ['null', () => 'null'],
    ['a number', () => '5'],
    ['a list', () => '[null, 1, "x"]'],
    ['an odd object', () => '{"__proto__":{"x":1},"constructor":5,"toString":null}'],
    ['very deep', () => '['.repeat(20_000)],
    ['objects in place of texts', (v) => v.replaceAll(`"${SECRET}"`, '{"a":[1]}')],
    ['numbers in place of texts', (v) => v.replaceAll(`"${SECRET}"`, '7')],
    ['nulls in place of texts', (v) => v.replaceAll(`"${SECRET}"`, 'null')],
  ]
  it.each(RUBBISH)('%s in the storage: the form shows and saves as before', async (_, change) => {
    for (const [, page, name, save] of PLACES) {
      await tab.load(page())
      await tab.type({ [name]: SECRET })
      expect(tab.stored()).toContain(SECRET)
      await tab.tamper(change)
      await tab.load(page())
      expect(tab.box(name).value).not.toMatch(/object Object|undefined|null/)
      await tab.type({ [name]: 'typed anew' })
      await tab.press(save)
      expect(JSON.stringify(tab.calls.at(-1)?.body)).toContain('typed anew')
      expect(tab.errors).toEqual([])
    }
  })

  it('a kept text moved to the tick or a password box is not put there', async () => {
    for (const name of ['marketingConsent', 'currentPassword', 'newPassword']) {
      await tab.load(profile())
      await tab.type({ country: SECRET })
      expect(tab.stored()).toContain(SECRET)
      await tab.tamper((v) => v.replaceAll('country', name).replaceAll(SECRET, 'on'))
      await tab.load(profile())
      expect((tab.box('marketingConsent') as HTMLInputElement).checked, name).toBe(false)
      for (const box of tab.document.querySelectorAll<HTMLInputElement>('[type=password]')) expect(box.value, name).toBe('')
    }
    expect(tab.errors).toEqual([])
  })
})

describe('S3: long text is never cut', () => {
  const answerWords = (name: string) => (text: string) => readAnswers({ [name]: text }).errors[name] ?? null
  // The page, the box, its limit, the button, and what the server says to a text.
  const BIG: [string, Page, number, string, (text: string) => string | null][] = [
    ['body', messages, 5000, 'Send', messageError],
    ['workExperience', application(), 2000, 'Save', answerWords('workExperience')],
    ['studyGaps', application(), 2000, 'Save', answerWords('studyGaps')],
    ['note', application(), 2000, 'Save', answerWords('note')],
  ]
  const SHORT = [['nationality', 100], ['qualification', 200], ['qualificationGrade', 100], ['englishTestOther', 100], ['englishTestScore', 50]] as const

  it.each(BIG)('%s: the browser is not told to cut, and one too many is refused at the box in the words of the server', async (name, page, max, save, server) => {
    await tab.load(page)
    expect(tab.box(name).hasAttribute('maxlength')).toBe(false)
    const long = 'x'.repeat(max + 1)
    await tab.type({ [name]: long })
    await tab.press(save)
    expect(tab.calls).toEqual([])
    expect(wordsAt(tab.box(name))).toContain(server(long))
    expect(tab.box(name).value).toBe(long)
    await tab.type({ [name]: long.slice(1) })
    await tab.press(save)
    expect(JSON.stringify(tab.calls[0]?.body)).toContain(long.slice(1))
  })

  it.each(SHORT)('%s, a short box: the same', async (name, max) => {
    const stored = name === 'englishTestOther' ? 'englishTestName' : name // one answer in two boxes
    await tab.load(application('app-1', { englishTest: 'taken', ...(stored !== name && { englishTestName: 'Mine' }) }))
    expect(tab.box(name).hasAttribute('maxlength')).toBe(false)
    const long = 'x'.repeat(max + 1)
    await tab.type({ [name]: long })
    await tab.press('Save')
    expect(tab.calls).toEqual([])
    expect(wordsAt(tab.box(name))).toContain(answerWords(stored)(long))
    expect(tab.box(name).value).toBe(long)
    await tab.type({ [name]: long.slice(1) })
    await tab.press('Save')
    expect(tab.calls[0]?.body.answers).toEqual({ [stored]: long.slice(1) })
  })

  it('a year with too many digits is not cut either', async () => {
    await tab.load(application())
    expect(tab.box('qualificationYear').hasAttribute('maxlength')).toBe(false)
  })

  it.each(BIG)('%s: used and allowed are shown, and a screen reader is not told at every key', async (name, page, max) => {
    await tab.load(page)
    await tab.type({ [name]: 'x'.repeat(41) })
    expect(countAt(tab.box(name), max)).toBe(41)
    const before = spoken(tab.document)
    for (const more of ['x', 'xx', 'xxx']) {
      await tab.type({ [name]: 'x'.repeat(41) + more })
      expect(countAt(tab.box(name), max)).toBe(41 + more.length)
      expect(spoken(tab.document)).toBe(before)
    }
  })

  it.each(BIG)('%s: the count and the server agree', async (name, page, max, save, server) => {
    const texts = {
      'exactly the limit': 'x'.repeat(max),
      'one more': 'x'.repeat(max + 1),
      'emoji up to the limit': '😀'.repeat(max / 2),
      'one emoji more': '😀'.repeat(max / 2 + 1),
      'half an emoji too many': `x${'😀'.repeat(max / 2)}`,
      'a letter of several parts': '👩‍👩‍👧'.repeat(Math.floor(max / 8) + 1),
      'line breaks up to the limit': `${'x\n'.repeat(max / 2 - 1)}xx`,
      'one line break more': `${'x\n'.repeat(max / 2)}x`,
      'spaces at the ends': `  ${'x'.repeat(max)}  `,
      'line breaks at the ends': `\n${'x'.repeat(max)}\n`,
      'too long between spaces': ` ${'x'.repeat(max + 1)} `,
    }
    for (const [what, text] of Object.entries(texts)) {
      await tab.load(page)
      await tab.type({ [name]: text })
      const used = countAt(tab.box(name), max)
      const before = tab.calls.length
      await tab.press(save)
      const sent = tab.calls.length > before
      expect(sent, `${what}: sent`).toBe(server(text) === null)
      expect(used! <= max, `${what}: ${used} of ${max}`).toBe(sent)
      if (!sent) expect(tab.box(name).value, what).toBe(text)
      if (!sent) await tab.type({ [name]: '' }) // so nothing is kept for the next one
    }
  })

  it('a kept text over the limit comes back whole', async () => {
    const long = 'x'.repeat(7000)
    await tab.load(messages)
    await tab.type({ body: long })
    await tab.load(messages)
    expect(tab.box('body').value).toBe(long)
    expect(countAt(tab.box('body'), 5000)).toBe(7000)
  })
})

describe('S5: the login has ended', () => {
  it.each(PLACES)('%s: the words say what to do, and doing it works', async (_, page, name, save) => {
    await tab.load(page())
    await tab.type({ [name]: SECRET })
    tab.answer(() => refusal(401))
    await tab.press(save)
    const alert = tab.$('[role=alert]')
    for (const words of [/login has ended/i, /new tab/i, /come back/i, /press .*again/i, /stays? here/i]) expect(alert.textContent).toMatch(words)
    expect(alert.textContent).not.toMatch(/lost|copy/i)
    const link = alert.querySelector('a')!
    expect(link.getAttribute('href')).toMatch(/^\/account\/sign-in(\?|$)/)
    expect(link.target).toBe('_blank')
    expect(link.rel.split(' ')).not.toContain('opener') // the new tab would get a copy of what this one keeps
    expect(tab.assign).not.toHaveBeenCalled()
    expect(tab.box(name).value).toBe(SECRET)
    expect(tab.stored()).toContain(SECRET)
    tab.answer(() => Response.json({ message: 'Done.' }))
    await tab.press(save)
    expect(tab.calls.at(-1)!.body).toEqual(tab.calls[0].body)
    expect(tab.$('[role=alert]').textContent).toBe('')
    expect(tab.asks()).toBe(false)
  })

  it('somebody else signed in meanwhile: refused as before, without a word of a new tab', async () => {
    await tab.load(messages)
    await tab.type({ body: SECRET })
    tab.session('other')
    tab.answer(() => refusal(403, 'This page was made for somebody else. Reload it.')) // the server's own words
    await tab.press('Send')
    expect(tab.text()).toContain('This was not saved. Copy what you typed, then reload this page.')
    expect(tab.text()).not.toMatch(/new tab/)
  })
})

describe('S6: no wrong question before leaving', () => {
  const PLACES: [string, () => Page, string, () => Promise<void>][] = [
    ['deleting the draft', () => application(), 'note', () => tab.press('Delete this application')],
    ...ENDS.map(([what, end]) => [what, () => profile(), 'country', end] as [string, () => Page, string, () => Promise<void>]),
  ]
  it.each(PLACES)('%s that worked: no form asks', async (_, page, name, act) => {
    await tab.load(page())
    await tab.type({ [name]: SECRET })
    expect(tab.asks()).toBe(true)
    await act()
    expect(tab.assign).toHaveBeenCalledTimes(1)
    expect(tab.asks()).toBe(false)
  })
  it.each(PLACES.flatMap(([what, page, name, act]) => FAILS.map(([how, answer]) => [what, how, page, name, act, answer] as const)))('%s that failed (%s): the form still asks, and no button is busy', async (_, __, page, name, act, answer) => {
    await tab.load(page())
    await tab.type({ [name]: SECRET })
    tab.answer(answer)
    await act()
    expect(tab.assign).not.toHaveBeenCalled()
    expect(tab.asks()).toBe(true)
    expect(tab.box(name).value).toBe(SECRET)
    expect(tab.document.querySelector('[aria-disabled=true], button:disabled')).toBeNull()
  })
})
