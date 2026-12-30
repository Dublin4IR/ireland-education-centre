// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The plain form of our own staff screens (messages, consultations) when the login has ended (F6): the server's words are
// shown and what was typed stays, so the same form can be sent again.
const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }))
const { ActionForm } = await import('../src/components/ActionForm')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ENDED = 'Your login has ended. Sign in again in a new tab, then save here again.'
let box: HTMLElement
let root: Root
let answer: Response
let sent: string[]
beforeEach(async () => {
  sent = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => (sent.push(String(init.body)), answer))
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await act(async () => root.render(<ActionForm path="/messages/reply" button="Send" fixed={{ student: 's' }}><textarea name="body" /></ActionForm>))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})
const press = () => act(async () => void box.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))

it.each([401, 403])('a %i with the words shows them and keeps the text; the next press sends it again', async (status) => {
  const area = box.querySelector('textarea')!
  area.value = 'A long answer'
  answer = Response.json({ errors: [{ message: ENDED }] }, { status })
  await press()
  expect(box.querySelector('[role=status]')!.textContent).toBe(ENDED)
  expect(area.value).toBe('A long answer')
  expect(refresh).not.toHaveBeenCalled()
  answer = Response.json({ message: 'Sent.' })
  await press()
  expect(sent).toHaveLength(2)
  expect(sent[1]).toBe(sent[0])
  expect(box.querySelector('[role=status]')!.textContent).toBe('Sent.')
  refresh.mockClear()
})

// S8: without an answer nobody knows whether it was done, so the words must not send an Adviser to press again.
const UNKNOWN: [string, () => Promise<Response>][] = [
  ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
  ['a gateway that gave up', async () => new Response('<html>', { status: 504 })],
]
it.each(UNKNOWN)('%s: it may have been done, look first; the text stays', async (_, how) => {
  vi.stubGlobal('fetch', how)
  box.querySelector('textarea')!.value = 'A long answer'
  await press()
  const says = box.textContent!
  expect(says).toMatch(/no answer/i)
  expect(says).toMatch(/may have been (done|sent)/i)
  expect(says).toMatch(/reload/i)
  expect(says).toMatch(/look|check/i)
  expect(says).not.toMatch(/did not work/i)
  expect(box.querySelector('textarea')!.value).toBe('A long answer')
  expect(box.querySelector('button')!.disabled).toBe(false)
  expect(refresh).not.toHaveBeenCalled()
})
it.each([[400, 'Write a message first.'], [404, 'Not found.'], [409, 'Taken.'], [500, 'Something went wrong.']])('a real refusal (%i) keeps its own words', async (status, message) => {
  box.querySelector('textarea')!.value = 'A long answer'
  answer = Response.json({ errors: [{ message }] }, { status })
  await press()
  expect(box.textContent).toContain(message)
  expect(box.textContent).not.toMatch(/may have been/i)
  expect(box.querySelector('textarea')!.value).toBe('A long answer')
})
