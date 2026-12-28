// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The real button on a colleague's page in a fake browser, with a fake fetch and a fake admin panel around it.
const toasts = vi.hoisted(() => [] as string[])
vi.mock('@payloadcms/ui', () => ({
  Button: ({ children, onClick, disabled }: { children: ReactNode; onClick?: () => void; disabled?: boolean }) => <button type="button" onClick={onClick} disabled={disabled}>{children}</button>,
  toast: { success: (text: string) => void toasts.push(text), error: (text: string) => void toasts.push(text) },
  useConfig: () => ({ config: { routes: { api: '/api' } } }),
  useDocumentInfo: () => ({ id: 'u1' }),
}))
const { ResetTotpButton } = await import('../src/components/ResetTotpButton')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PASSWORD = 'Qw7rTy9pLk2mNb4v'
let sent: string[]
let answer: () => Promise<Response>
let sure: boolean
let box: HTMLElement
let root: Root
beforeEach(async () => {
  sent = []
  toasts.length = 0
  sure = true
  answer = async () => Response.json({ message: '2-step login reset.', password: PASSWORD })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: { method?: string }) => (sent.push(`${init?.method} ${url}`), answer())))
  vi.stubGlobal('confirm', vi.fn(() => sure))
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await act(async () => root.render(<ResetTotpButton />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

// What the Admin sees, wherever on the page it is, boxes included.
const seen = () => [document.body.textContent, ...[...document.querySelectorAll('input, textarea')].map((i) => (i as HTMLInputElement).value)].join(' ')
const button = (name: RegExp) => [...document.querySelectorAll('button')].find((b) => name.test(b.textContent ?? ''))
const click = (name: RegExp) => act(async () => void button(name)!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
// Asked by the browser's own question or by one on the page: both are fine.
const press = async () => {
  await click(/reset 2-step/i)
  if (!sent.length && sure) await click(/^yes/i)
}

it('asks first; no means nothing is sent', async () => {
  sure = false
  await click(/reset 2-step/i)
  expect(sent).toEqual([])
  expect(vi.mocked(window.confirm).mock.calls.length > 0 || !!button(/^yes/i), 'a question').toBe(true)
  expect(seen()).not.toContain(PASSWORD)
})

it('shows the new password until the Admin closes it, with the words that go with it', async () => {
  await press()
  expect(sent).toEqual(['POST /api/users/u1/reset-2fa'])
  expect(seen()).toContain(PASSWORD)
  expect(seen()).toMatch(/once/i)
  expect(seen()).toMatch(/safe/i)
  expect(seen()).toMatch(/e-?mail/i)
  expect(toasts.join(), 'a message that goes away by itself').not.toContain(PASSWORD)

  vi.useFakeTimers()
  await act(async () => void (await vi.advanceTimersByTimeAsync(10 * 60_000)))
  expect(seen(), 'ten minutes later').toContain(PASSWORD)
  vi.useRealTimers()

  await click(/close|done|hide/i)
  expect(seen()).not.toContain(PASSWORD)
  expect(sent).toHaveLength(1)
  expect(button(/reset 2-step/i), 'the button is still there').toBeDefined()
})

it("says the server's reason when it is refused, or that it did not work, and shows no password", async () => {
  const told = () => `${toasts.join()} ${seen()}`
  answer = async () => Response.json({ errors: [{ message: 'Ask another Admin to reset your 2-step login.' }] }, { status: 403 })
  await press()
  expect(told()).toContain('Ask another Admin to reset your 2-step login.')
  answer = async () => new Response('<html>', { status: 502 })
  await press()
  expect(told()).toMatch(/did not work/i)
  expect(told()).not.toContain(PASSWORD)
})

it('pressed twice at once it sends one reset, or the first password shown would be over already', async () => {
  const slow = Promise.withResolvers<Response>()
  answer = () => slow.promise
  await press()
  await click(/reset 2-step/i)
  expect(sent).toHaveLength(1)
  await act(async () => slow.resolve(Response.json({ message: '2-step login reset.', password: PASSWORD })))
  expect(seen()).toContain(PASSWORD)
})
