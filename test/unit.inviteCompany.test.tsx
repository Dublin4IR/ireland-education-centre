// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real button on the quote screen in a fake browser, with a fake fetch. The admin panel's document is a fake too.
const doc = vi.hoisted(() => ({ id: 'q1' as string | undefined }))
vi.mock('@payloadcms/ui', () => ({ useDocumentInfo: () => ({ id: doc.id }) }))
const { InviteCompany } = await import('../src/components/InviteCompany')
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
})

const show = () => act(async () => root.render(<InviteCompany />))
const press = () => act(async () => void box.querySelector('button')!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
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

it("says the server's reason, or that it did not work", async () => {
  await show()
  answer = async () => Response.json({ errors: [{ message: 'This person is in the company already.' }] }, { status: 409 })
  await press()
  expect(box.querySelector('[role=alert]')!.textContent).toBe('This person is in the company already.')
  answer = async () => Promise.reject(new TypeError('Failed to fetch'))
  await press()
  expect(box.querySelector('[role=alert]')!.textContent).toBe('That did not work.')
})

it('shows nothing on a quote not saved yet', async () => {
  doc.id = undefined
  await show()
  expect(box.innerHTML).toBe('')
})
