// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LeadsPrivacyForm } from '../src/components/LeadsPrivacyForm'
import { run } from './a11y.wcag22.helpers'

const refresh = vi.fn()
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))

// The real component in a fake browser (happy-dom) with a fake fetch that answers when the test says so.
// React's own `act` needs this flag (React docs, "act").
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Call = { url: string; body: { email: string; action: string; requestCameFromThisAddress: boolean }; answer: (status: number, body: unknown) => void; fail: () => void }
let calls: Call[]
let box: HTMLElement
let root: Root

beforeEach(async () => {
  calls = []
  refresh.mockClear()
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: { body: string }) => new Promise<Response>((resolve, reject) => {
      calls.push({
        url,
        body: JSON.parse(init.body),
        answer: (status, body) => resolve(new Response(JSON.stringify(body), { status })),
        fail: () => reject(new TypeError('Failed to fetch')),
      })
    })),
  )
  box = document.createElement('div')
  document.body.appendChild(box)
  root = createRoot(box)
  await act(async () => root.render(<LeadsPrivacyForm />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})

const input = () => box.querySelector('#privacy-email') as HTMLInputElement
const tick = () => box.querySelector('#privacy-came') as HTMLInputElement
const button = (name: RegExp) => [...box.querySelectorAll('button')].find((b) => name.test(b.textContent ?? '')) as HTMLButtonElement | undefined
const text = () => box.textContent ?? ''
const type = async (value: string) =>
  act(async () => {
    // React tracks the value itself, so the browser's own setter is used and the event is the one a keyboard makes.
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), value)
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
const click = async (el: HTMLElement | undefined) => act(async () => void el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
const settled = async (run: () => void) => act(async () => void run())

const NO_ANSWER = 'No answer came from the server. It may have been done all the same: reload this page and look at the list "Exports and deletions" before you try again.'
const NONE = { account: null, papers: [], caseRecords: [], companyInvites: 0, quoteRequests: [], signups: [] }
const FOUND = { ...NONE, quoteRequests: [{ id: 'q1', createdAt: '2026-12-01T10:00:00.000Z', status: 'new', stays: false }], signups: [{ id: 's1', pillar: '5', createdAt: '2026-12-02T10:00:00.000Z', confirmed: false }] }
const start = async (email: string) => {
  await type(email)
  await click(tick())
  await click(button(/^Find$/))
}
const everythingDisabled = () => [input(), tick(), ...box.querySelectorAll('button')].every((el) => (el as HTMLInputElement).disabled)

describe('the privacy screen', () => {
  it('locks the address, the tick and every button until the answer arrives (1a), then frees them', async () => {
    await start('a@test.invalid')
    expect(calls).toHaveLength(1)
    expect(everythingDisabled()).toBe(true)
    await settled(() => calls[0].answer(200, FOUND))
    expect(text()).toContain('1 quote request(s) and 1 sign-up(s)')
    expect(input().disabled).toBe(false)
    expect(tick().disabled).toBe(false)
    expect(button(/Delete everything/)!.disabled).toBe(false)
    // While an export is on its way the same lock holds, with the result still on the screen.
    await click(button(/Export/))
    expect(everythingDisabled()).toBe(true)
    await settled(() => calls[1].answer(200, FOUND))
    expect(everythingDisabled()).toBe(false)
  })

  it('export and delete send the address the shown result belongs to, never what is in the box now (1b)', async () => {
    await start('a@test.invalid')
    // Something changes the box while the answer is on its way (autofill, a script): the lock cannot stop that. The change
    // takes the tick back and an answer without a tick is not shown (see the next test); here the tick is put back
    // by the same kind of script, so the rows of A are shown with B in the box.
    await type('b@test.invalid')
    tick().removeAttribute('disabled') // what such a script does; a person cannot click a locked box
    await click(tick())
    expect(tick().checked).toBe(true)
    await settled(() => calls[0].answer(200, FOUND))
    expect(input().value).toBe('b@test.invalid')
    expect(text()).toContain('What is held for a@test.invalid')
    await click(button(/Export/))
    expect(calls[1].body).toMatchObject({ email: 'a@test.invalid', action: 'export', requestCameFromThisAddress: true })
    await settled(() => calls[1].answer(200, FOUND))
    await click(button(/Delete everything/))
    expect(box.querySelector('[role=alertdialog]')!.textContent).toContain('a@test.invalid')
    expect(box.querySelector('[role=alertdialog]')!.textContent).not.toContain('b@test.invalid')
    await click(button(/Yes, delete/))
    expect(calls[2].body).toMatchObject({ email: 'a@test.invalid', action: 'delete', requestCameFromThisAddress: true })
  })

  it('an answer that arrives after the tick was taken back, or the address changed, is not shown', async () => {
    await start('a@test.invalid')
    await type('b@test.invalid')
    await settled(() => calls[0].answer(200, FOUND))
    expect(text()).not.toContain('What is held')
    expect(button(/Delete everything/)).toBeUndefined()
    expect(tick().checked).toBe(false)
    expect(everythingDisabled()).toBe(false) // and the form is free again
  })

  it('changing the address clears the result, the question and the tick (2)', async () => {
    await start('a@test.invalid')
    await settled(() => calls[0].answer(200, FOUND))
    await click(button(/Delete everything/))
    expect(box.querySelector('[role=alertdialog]')).not.toBeNull()
    await type('b@test.invalid')
    expect(box.querySelector('[role=alertdialog]')).toBeNull()
    expect(button(/Delete everything/)).toBeUndefined()
    expect(text()).not.toContain('What is held')
    expect(tick().checked).toBe(false)
    expect(button(/^Find$/)!.disabled).toBe(true) // needs the tick again
  })

  it('unticking "the request came from this address" after a find blocks export and delete too, and clears the result', async () => {
    await start('a@test.invalid')
    await settled(() => calls[0].answer(200, FOUND))
    await click(button(/Delete everything/))
    expect(box.querySelector('[role=alertdialog]')).not.toBeNull()
    await click(tick())
    expect(tick().checked).toBe(false)
    expect(button(/Export/)).toBeUndefined()
    expect(button(/Delete everything/)).toBeUndefined()
    expect(button(/Yes, delete/)).toBeUndefined()
    expect(box.querySelector('[role=alertdialog]')).toBeNull()
    expect(calls).toHaveLength(1) // nothing more was sent
    // Ticking again does not bring the old result back: a new find is needed.
    await click(tick())
    expect(button(/Export/)).toBeUndefined()
  })

  it('a second click during a delete does not start another or replace the true result (3)', async () => {
    await start('a@test.invalid')
    await settled(() => calls[0].answer(200, FOUND))
    await click(button(/Delete everything/))
    const yes = button(/Yes, delete/)!
    await click(yes)
    await click(yes)
    await click(yes)
    expect(calls.filter((c) => c.body.action === 'delete')).toHaveLength(1)
    await settled(() => calls[1].answer(200, { deleted: { quoteRequests: 1, signups: 1 } }))
    expect(text()).toContain('Deleted 1 quote request(s) and 1 sign-up(s).')
    expect(text()).not.toContain('That did not work')
    expect(button(/Delete everything/)).toBeUndefined()
    expect(calls).toHaveLength(2)
  })

  it('a network failure says so and frees the form (4)', async () => {
    await start('a@test.invalid')
    expect(everythingDisabled()).toBe(true)
    await settled(() => calls[0].fail())
    expect(box.querySelector('[role=alert]')!.textContent).toBe('No answer came from the server. Check your connection and press Find again.')
    expect(input().disabled).toBe(false)
    expect(tick().disabled).toBe(false)
    expect(button(/^Find$/)!.disabled).toBe(false)
    // Same for a delete that fails halfway: the result stays and the buttons work.
    await click(button(/^Find$/))
    await settled(() => calls[1].answer(200, FOUND))
    await click(button(/Delete everything/))
    await click(button(/Yes, delete/))
    await settled(() => calls[2].fail())
    expect(box.querySelector('[role=alert]')!.textContent).toBe(NO_ANSWER)
    expect(text()).toContain('What is held for a@test.invalid')
    expect(button(/Yes, delete/)!.disabled).toBe(false)
  })

  it('an export or a delete whose answer is lost or broken may have been done, and says so (D-04)', async () => {
    await start('a@test.invalid')
    await settled(() => calls[0].answer(200, FOUND))
    await click(button(/Export as JSON/))
    await settled(() => calls[1].fail())
    expect(box.querySelector('[role=alert]')!.textContent).toBe(NO_ANSWER)
    await click(button(/Export as JSON/))
    await settled(() => calls[2].answer(504, 'no words of ours'))
    expect(box.querySelector('[role=alert]')!.textContent).toBe(NO_ANSWER)
  })

  it('shows the server\u2019s own words for a refusal and says nothing is held for an empty find', async () => {
    await start('a@test.invalid')
    await settled(() => calls[0].answer(403, { errors: [{ message: 'You are not allowed to perform this action.' }] }))
    expect(box.querySelector('[role=alert]')!.textContent).toBe('You are not allowed to perform this action.')
    await click(button(/^Find$/))
    await settled(() => calls[1].answer(200, NONE))
    expect(box.querySelector('[role=status]')!.textContent).toBe('Nothing is held for that address.')
  })
})

const COUNTS = { savedItems: 2, messages: 3, signIns: 4, consultations: 1, futureBookings: 1, draftApplications: 1, openApplications: 1, closedApplications: 2 }
const STUDENT = { id: 'a1', kind: 'student', emailConfirmed: true, createdAt: '2026-10-01T10:00:00.000Z', lastSigninAt: null, counts: COUNTS, companies: [] }
const paper = (more: object) => ({ file: 'f 1.pdf', name: '<b>Pass</b>port.pdf', kind: 'passport_photo_page', check: 'clean', stays: false, addedBy: 'the student', addedAt: '2026-11-01T10:00:00.000Z', ...more })
const EVERYTHING = {
  ...FOUND,
  account: STUDENT,
  papers: [paper({}), paper({ file: null, name: 'CV.pdf', kind: 'cv', check: 'pending' }), paper({ file: 'p.pdf', name: 'Offer.pdf', kind: 'enrolment_proof', stays: true, addedBy: 'IEC' })],
  caseRecords: [{ id: 'c1', sentAt: '2025-01-01T10:00:00.000Z', closedAt: null, outcome: null }],
  companyInvites: 1,
}
const show = async (found: object) => {
  await start('a@test.invalid')
  await settled(() => calls[0].answer(200, found))
}
const again = () => box.querySelector('#privacy-again') as HTMLInputElement
const put = async (el: HTMLInputElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
const problems = async () => (await run(`<!DOCTYPE html><html lang="en"><body><main><h1>Privacy requests</h1>${box.innerHTML}</main></body></html>`)).violations

const reference = () => box.querySelector('#privacy-reference') as HTMLInputElement

it('says that a consultation to come is cancelled and its time withdrawn, not free again', async () => {
  await show(EVERYTHING)
  expect(text()).toContain('1 consultation(s) still to come: the time is withdrawn and the Adviser is told.')
  expect(text()).not.toContain('free again')
})

describe('the request reference', () => {
  it('goes with every export and delete, and each that worked brings the list below up to date', async () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await show(EVERYTHING)
    expect(calls[0].body).not.toHaveProperty('reference') // a search needs none
    expect(box.querySelector(`#${reference().getAttribute('aria-describedby')}`)!.textContent).toBe('The number you gave this request. Not a name, an email address or a phone number.')
    await put(reference(), 'REQ-014')
    await click(button(/Export as PDF/))
    expect(calls[1].body).toMatchObject({ action: 'export', reference: 'REQ-014' })
    expect(refresh).not.toHaveBeenCalled()
    await settled(() => calls[1].answer(200, {}))
    expect(refresh).toHaveBeenCalledTimes(1)
    await click(button(/^Delete the account$/))
    await put(again(), 'a@test.invalid')
    await click(button(/^Yes, delete the account$/))
    expect(calls[2].body).toMatchObject({ action: 'delete', reference: 'REQ-014' })
    await settled(() => calls[2].answer(400, { errors: [{ data: { errors: [{ message: 'Enter the reference of this request.' }] } }] }))
    expect([box.querySelector('[role=alert]')!.textContent, reference().value, refresh.mock.calls.length]).toEqual(['Enter the reference of this request.', 'REQ-014', 1])
    await click(button(/Delete only the quote requests/))
    await click(button(/Yes, delete them/))
    expect(calls[3]).toMatchObject({ url: '/api/leads/privacy', body: { action: 'delete', reference: 'REQ-014' } })
    await settled(() => calls[3].answer(200, { deleted: { quoteRequests: 1, signups: 1 } }))
    expect(refresh).toHaveBeenCalledTimes(2)
    vi.restoreAllMocks()
  })

  it('is forgotten when another person is searched for', async () => {
    await show(EVERYTHING)
    await put(reference(), 'REQ-014')
    await click(button(/^Find$/))
    await settled(() => calls[1].answer(200, FOUND))
    expect(reference().value).toBe('')
  })
})

describe('a person with an account', () => {
  it('says what goes and what stays before the delete, and lists each paper with its own link', async () => {
    await show(EVERYTHING)
    for (const words of [
      'Student account', '2 saved item(s), 3 message(s) and 1 application(s) not sent', '2 paper(s), with their files', 'the Adviser is told', '1 quote request(s) and 1 sign-up(s) with this address',
      'A short record of 3 sent application(s): name, email, course, dates and outcome, until the legal period', '1 still open will be closed as withdrawn', '1 proof(s) of enrolment, until the legal period',
      'They cannot be deleted here', '1 invitation(s) to a company', 'cannot be opened (virus check: pending)',
    ]) expect(text(), words).toContain(words)
    const links = [...box.querySelectorAll('a')]
    expect(links.map((a) => [a.getAttribute('href'), a.target, a.rel])).toEqual([['/api/student-documents/file/f%201.pdf?staff=1', '_blank', 'noreferrer'], ['/api/student-documents/file/p.pdf?staff=1', '_blank', 'noreferrer']])
    expect(links[0].getAttribute('aria-label')).toContain('passport photo page')
    expect(box.querySelector('b'), 'a file name is text').toBeNull()
    expect(calls.map((c) => c.url), 'nothing is opened or asked by itself').toEqual(['/api/leads/privacy/person'])
  })

  it('an account nobody confirmed: the quotes are not part of its delete, and the screen says why', async () => {
    await show({ ...FOUND, account: { ...STUDENT, emailConfirmed: false } })
    expect(text()).toContain('Nobody confirmed this address')
    expect(text()).toContain('because nobody confirmed that the account belongs to it')
    expect(text()).not.toContain('sign-up(s) with this address.')
  })

  it.each([
    [{ lastPerson: true, lastAdmin: false }, 'the last person in the company Co Ltd'],
    [{ lastPerson: false, lastAdmin: true }, 'Sales or an Admin must then invite a new company admin'],
    [{ lastPerson: false, lastAdmin: false }, 'The company Co Ltd and the other people in it stay'],
  ])('a company person: %o', async (company, words) => {
    await show({ ...FOUND, account: { ...STUDENT, kind: 'company', companies: [{ name: 'Co Ltd', ...company }] } })
    expect(text()).toContain('Company person')
    expect(text()).toContain(words)
    expect(text()).toContain('The place in each company.')
    expect(text()).not.toMatch(/paper\(s\), with|saved item/)
  })

  it('deletes only after the address is typed again, for the account that was found, once', async () => {
    await show(EVERYTHING)
    await click(button(/^Delete the account$/))
    expect(calls).toHaveLength(1)
    const yes = () => button(/^Yes, delete the account$/)!
    expect(yes().disabled).toBe(true)
    await put(again(), 'a@test.invalid')
    await click(yes())
    await click(yes())
    expect(calls).toHaveLength(2)
    expect(calls[1]).toMatchObject({ url: '/api/leads/privacy/person', body: { email: 'a@test.invalid', action: 'delete', account: 'a1', emailConfirmed: true, createdAt: STUDENT.createdAt, typedAgain: 'a@test.invalid', requestCameFromThisAddress: true } })
    expect(everythingDisabled()).toBe(true)
    await settled(() => calls[1].answer(409, { errors: [{ message: 'Nothing was deleted now.' }] }))
    expect(box.querySelector('[role=alert]')!.textContent).toBe('Nothing was deleted now.')
    await click(yes())
    await settled(() => calls[2].answer(200, { message: 'ok' }))
    expect(box.querySelector('[role=status]')!.textContent).toContain('The account was deleted.')
    expect(text()).not.toContain('What is held')
  })

  it('what was typed again is forgotten when the question is closed', async () => {
    await show(EVERYTHING)
    await click(button(/^Delete the account$/))
    await put(again(), 'a@test.invalid')
    await click(button(/No, keep it/))
    await click(button(/^Delete the account$/))
    expect(again().value).toBe('')
  })

  it('the quotes alone go through the other endpoint, and the button does not promise everything', async () => {
    await show(EVERYTHING)
    expect(button(/Delete everything held/)).toBeUndefined()
    await click(button(/Delete only the quote requests/))
    await click(button(/Yes, delete them/))
    expect(calls[1]).toMatchObject({ url: '/api/leads/privacy', body: { action: 'delete', email: 'a@test.invalid' } })
  })

  it('a short record alone is not "nothing held", and has no delete button', async () => {
    await show({ ...NONE, caseRecords: EVERYTHING.caseRecords })
    expect(text()).toContain('What is held for')
    expect([...box.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['Find', 'Export as JSON', 'Export as PDF'])
  })

  it('hands the file over as a download, and shows none of it on the page', async () => {
    const [make, drop] = [vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x'), vi.spyOn(URL, 'revokeObjectURL').mockReturnValue()]
    const clicked: string[] = []
    const real = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked.push(`${this.href} ${this.download}`)
    })
    await show(EVERYTHING)
    for (const [i, format] of ['json', 'pdf'].entries()) {
      await click(button(new RegExp(format, 'i')))
      expect(calls[i + 1].body).toMatchObject({ action: 'export', format, email: 'a@test.invalid' })
      await settled(() => calls[i + 1].answer(200, { secret: 'words of the person' }))
      expect(clicked[i]).toMatch(new RegExp(`^blob:x iec-privacy-request-\\d{4}-\\d\\d-\\d\\d\\.${format}$`)) // no address in the name
    }
    expect(text()).not.toContain('words of the person')
    for (const spy of [make, drop, real]) spy.mockRestore()
  })

  it('passes the WCAG 2.2 rules empty, with everything on it, and with each question open', async () => {
    expect(await problems()).toEqual([])
    await show(EVERYTHING)
    expect(await problems()).toEqual([])
    await click(button(/^Delete the account$/))
    expect(again()).not.toBeNull()
    expect(await problems()).toEqual([])
    await click(button(/Delete only the quote requests/))
    expect(box.querySelector('[role=alertdialog]')).not.toBeNull()
    expect(await problems()).toEqual([])
  })
})
