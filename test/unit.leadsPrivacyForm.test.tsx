// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LeadsPrivacyForm } from '../src/components/LeadsPrivacyForm'

// The real component in a fake browser (happy-dom) with a fake fetch that answers when the test says so.
// React's own `act` needs this flag (React docs, "act").
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Call = { body: { email: string; action: string; requestCameFromThisAddress: boolean }; answer: (status: number, body: unknown) => void; fail: () => void }
let calls: Call[]
let box: HTMLElement
let root: Root

beforeEach(async () => {
  calls = []
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init: { body: string }) => new Promise<Response>((resolve, reject) => {
      calls.push({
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

const FOUND = { quoteRequests: [{ id: 'q1', createdAt: '2026-12-01T10:00:00.000Z', status: 'new' }], signups: [{ id: 's1', pillar: '5', createdAt: '2026-12-02T10:00:00.000Z', confirmed: false }] }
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
    expect(box.querySelector('[role=alert]')!.textContent).toBe('That did not work.')
    expect(input().disabled).toBe(false)
    expect(tick().disabled).toBe(false)
    expect(button(/^Find$/)!.disabled).toBe(false)
    // Same for a delete that fails halfway: the result stays and the buttons work.
    await click(button(/^Find$/))
    await settled(() => calls[1].answer(200, FOUND))
    await click(button(/Delete everything/))
    await click(button(/Yes, delete/))
    await settled(() => calls[2].fail())
    expect(box.querySelector('[role=alert]')!.textContent).toBe('That did not work.')
    expect(text()).toContain('What is held for a@test.invalid')
    expect(button(/Yes, delete/)!.disabled).toBe(false)
  })

  it('shows the server\u2019s own words for a refusal and says nothing is held for an empty find', async () => {
    await start('a@test.invalid')
    await settled(() => calls[0].answer(403, { errors: [{ message: 'You are not allowed to perform this action.' }] }))
    expect(box.querySelector('[role=alert]')!.textContent).toBe('You are not allowed to perform this action.')
    await click(button(/^Find$/))
    await settled(() => calls[1].answer(200, { quoteRequests: [], signups: [] }))
    expect(box.querySelector('[role=status]')!.textContent).toBe('Nothing is held for that address.')
  })
})
