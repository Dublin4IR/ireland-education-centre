// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real button on the quote screen in a fake browser, with a fake fetch. The admin panel's document is a fake too.
const doc = vi.hoisted(() => ({ id: 'q1' as string | undefined, account: null as string | null }))
vi.mock('@payloadcms/ui', () => ({
  useDocumentInfo: () => ({ id: doc.id }),
  useFormFields: (pick: (c: [Record<string, { value: unknown }>]) => unknown) => pick([{ account: { value: doc.account } }]),
}))
const { InviteCompany, WithdrawInvite } = await import('../src/components/InviteCompany')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let sent: { url: string; body: unknown }[]
let answer: () => Promise<Response>
let box: HTMLElement
let root: Root
beforeEach(() => {
  sent = []
  answer = async () => Response.json({ message: 'ok' })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => (sent.push({ url, body: JSON.parse(init.body) }), answer())))
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
  doc.id = 'q1'
  doc.account = null
})

const show = () => act(async () => root.render(<InviteCompany />))
const click = (text: string) =>
  act(async () => void [...box.querySelectorAll('button')].find((b) => b.textContent === text)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const press = async () => {
  await click('Invite to an account')
  await click('Yes, send the invite')
}
const type = (value: string) =>
  act(async () => {
    const input = box.querySelector('input')!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

it('sends the quote, and the other address only when one is typed', async () => {
  await show()
  expect(box.querySelector('label')!.getAttribute('for')).toBe(box.querySelector('input')!.id)
  await press()
  await type(' other@test.invalid ')
  await press()
  expect(sent).toEqual([
    { url: '/api/company-members/invite-from-quote', body: { quote: 'q1' } },
    { url: '/api/company-members/invite-from-quote', body: { quote: 'q1', email: 'other@test.invalid' } },
  ])
  expect(box.querySelector('[role=status]')!.textContent).toContain('on its way')
})

it('asks first, naming the address; Cancel sends nothing', async () => {
  await show()
  await click('Invite to an account')
  expect(box.textContent).toContain("Email an invite to the quote's address?")
  await click('Cancel')
  await type('other@test.invalid')
  await click('Invite to an account')
  expect(box.textContent).toContain('Email an invite to other@test.invalid?')
  await click('Cancel')
  expect(sent).toEqual([])
  expect(box.querySelector('button')!.textContent).toBe('Invite to an account')
})

it("says the server's reason, or that no answer came and it may have been done", async () => {
  await show()
  answer = async () => Response.json({ errors: [{ message: 'This person is in the company already.' }] }, { status: 409 })
  await press()
  expect(box.querySelector('[role=alert]')!.textContent).toBe('This person is in the company already.')
  answer = async () => Promise.reject(new TypeError('Failed to fetch'))
  await press()
  const words = 'No answer came from the server. It may have been done all the same: look under Company members before you try again.'
  expect(box.querySelector('[role=alert]')!.textContent).toBe(words)
  answer = async () => new Response('<h1>Gateway timeout</h1>', { status: 504 })
  await press()
  expect(box.querySelector('[role=alert]')!.textContent).toBe(words)
})

it('shows nothing on a quote not saved yet', async () => {
  doc.id = undefined
  await show()
  expect(box.innerHTML).toBe('')
})

describe('withdrawing a waiting invite', () => {
  const showWithdraw = () => act(async () => root.render(<WithdrawInvite />))
  it('asks, then sends the row; says the reason when refused', async () => {
    doc.id = 'm1'
    await showWithdraw()
    vi.stubGlobal('confirm', vi.fn(() => false))
    await click('Withdraw the invite')
    expect(sent).toEqual([])
    vi.stubGlobal('confirm', vi.fn(() => true))
    await click('Withdraw the invite')
    expect(sent).toEqual([{ url: '/api/company-members/remove', body: { member: 'm1' } }])
    expect(box.querySelector('[role=status]')!.textContent).toBe('The invite is withdrawn.')
    answer = async () => Response.json({ errors: [{ message: 'There is no such person or invite in your company.' }] }, { status: 404 })
    await click('Withdraw the invite')
    expect(box.querySelector('[role=alert]')!.textContent).toBe('There is no such person or invite in your company.')
  })
  it('is not shown once someone has joined', async () => {
    doc.id = 'm1'
    doc.account = 'a1'
    await showWithdraw()
    expect(box.innerHTML).toBe('')
  })
})
