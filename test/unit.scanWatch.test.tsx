// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ScanWatch, type Watched } from '../src/app/(frontend)/account/_lib/ScanWatch'
import { text } from '../src/app/(frontend)/account/_lib/text'

// D1: when the open documents page asks again, when it stops, and what it says. The answers are fakes.
const refresh = vi.hoisted(() => vi.fn())
const router = vi.hoisted(() => ({ refresh }))
vi.mock('next/navigation', () => ({ useRouter: () => router }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const file = (id: string, state: Watched['state'] = 'pending'): Watched => ({ id, name: `${id}.pdf`, state })
const SECOND = 1000
const MINUTE = 60 * SECOND
let root: Root
let box: HTMLElement
let hidden = false
let answer: () => Promise<Response>
const asked = vi.fn(() => answer())
const show = (files: Watched[], lateIn?: number) => act(async () => root.render(<ScanWatch files={files} lateIn={lateIn} />))
const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const still = (...waiting: string[]) => () => Promise.resolve(Response.json({ waiting }))

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  answer = still('a')
  vi.stubGlobal('fetch', asked)
  vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden)
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  asked.mockClear()
  refresh.mockClear()
})

it('asks every 15 seconds for 10 minutes, then once a minute, and draws nothing anew while the answer is the same', async () => {
  await show([file('a'), file('b', 'clean')])
  await pass(14 * SECOND)
  expect(asked).not.toHaveBeenCalled()
  await pass(10 * MINUTE - 14 * SECOND)
  expect(asked.mock.calls.length).toBeGreaterThanOrEqual(39)
  expect(asked.mock.calls.length).toBeLessThanOrEqual(40)
  const first = asked.mock.calls.length
  await pass(10 * MINUTE)
  expect(asked.mock.calls.length - first).toBe(10)
  expect(refresh).not.toHaveBeenCalled()
})

it('nothing waits: it never asks', async () => {
  await show([file('a', 'clean'), file('b', 'infected')])
  await pass(5 * MINUTE)
  expect(asked).not.toHaveBeenCalled()
})

it('a hidden page asks nothing, and asks at once when it is seen again', async () => {
  await show([file('a')])
  hidden = true
  await pass(5 * MINUTE)
  expect(asked).not.toHaveBeenCalled()
  hidden = false
  await pass(SECOND)
  expect(asked).toHaveBeenCalledTimes(1)
})

it('one answer came: the page is read again, says it once, and goes on for the other file, then stops', async () => {
  await show([file('a'), file('b')])
  expect(box.querySelector('[role=status]')!.textContent).toBe('')
  answer = still('b')
  await pass(15 * SECOND)
  expect(refresh).toHaveBeenCalledTimes(1)
  await show([file('a', 'clean'), file('b')])
  const said = () => box.querySelector('[role=status]')!.textContent
  expect(said()).toBe(`a.pdf: ${text.documents.ready}`)
  await show([file('a', 'clean'), file('b')]) // read again for another reason: the same words, not said again
  expect(said()).toBe(`a.pdf: ${text.documents.ready}`)
  answer = still()
  await pass(15 * SECOND)
  await show([file('a', 'clean'), file('b', 'infected')])
  expect(said()).toBe(`b.pdf: ${text.documents.infected}`)
  asked.mockClear()
  await pass(5 * MINUTE)
  expect(asked).not.toHaveBeenCalled()
})

it('no connection or a server error: it goes on; somebody else by now: it stops, and the page stays', async () => {
  await show([file('a')])
  for (const next of [() => Promise.reject(new Error('offline')), async () => new Response('x', { status: 500 }), async () => new Response('<p>', { status: 200 })]) {
    answer = next
    asked.mockClear()
    await pass(15 * SECOND)
    expect(asked).toHaveBeenCalledTimes(1)
  }
  answer = async () => new Response('{}', { status: 403 })
  await pass(15 * SECOND)
  asked.mockClear()
  await pass(5 * MINUTE)
  expect(asked).not.toHaveBeenCalled()
  expect(refresh).not.toHaveBeenCalled()
})

it('signed out: it asks on once a minute, and at the old pace once the login is back', async () => {
  await show([file('a')])
  answer = async () => new Response('{}', { status: 401 })
  await pass(15 * SECOND)
  asked.mockClear()
  await pass(5 * MINUTE)
  expect(asked).toHaveBeenCalledTimes(5)
  expect(refresh).not.toHaveBeenCalled()
  answer = still('a')
  await pass(MINUTE)
  asked.mockClear()
  await pass(MINUTE)
  expect(asked).toHaveBeenCalledTimes(4)
  answer = still()
  await pass(15 * SECOND)
  expect(refresh).toHaveBeenCalledTimes(1)
})

it('a slow answer: no second question on top of it', async () => {
  answer = () => new Promise(() => undefined)
  await show([file('a')])
  await pass(2 * MINUTE)
  expect(asked).toHaveBeenCalledTimes(1)
})

it('an hour without an answer: the page is read again once, for its other words', async () => {
  await show([file('a')], 5 * MINUTE)
  await pass(4 * MINUTE + 50 * SECOND)
  expect(refresh).not.toHaveBeenCalled()
  await pass(30 * SECOND)
  expect(refresh).toHaveBeenCalled()
  refresh.mockClear()
  await show([file('a')], undefined)
  await pass(10 * MINUTE)
  expect(refresh).not.toHaveBeenCalled()
})
