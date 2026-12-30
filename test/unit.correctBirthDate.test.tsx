// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { boxes, groupOf, putDay } from './birthDate.helpers'

// The correction of a birth date in the admin panel, with a server that answers oddly. With the real one: integration.birthDate.test.tsx.
vi.mock('@payloadcms/ui', () => ({
  Button: ({ children, onClick }: { children: string; onClick: () => void }) => <button type="button" onClick={onClick}>{children}</button>,
  useConfig: () => ({ config: { routes: { api: '/api' } } }),
}))
const { CorrectBirthDate } = await import('../src/components/CorrectBirthDate')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let box: HTMLElement
let root: Root
let answer: () => Promise<Response>
beforeEach(async () => {
  vi.stubGlobal('fetch', () => answer())
  window.confirm = () => true
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await act(async () => root.render(<CorrectBirthDate id="1" day="2000-04-03" />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})
const correct = async () => {
  await act(async () => putDay(box, '2000-04-04'))
  await act(async () => box.querySelector('button')!.click())
}
const shown = () => box.querySelector('p')!.textContent

it.each([
  ['a page of something in between', async () => new Response('<html>', { status: 200 })],
  ['no words', async () => Response.json({})],
  ['nothing at all', async () => Promise.reject(new TypeError('Failed to fetch'))],
])('%s: the old date stays on the screen, with the boxes as they were, and it says to look first', async (_, how) => {
  answer = how
  await correct()
  expect(shown()).toBe('3 April 2000')
  expect(boxes(box).day.value).toBe('4')
  expect(box.querySelector('[role=status]')!.textContent).toMatch(/no answer came/i)
})

it('an answer of ours changes it', async () => {
  answer = async () => Response.json({ message: 'Corrected.' })
  await correct()
  expect(shown()).toBe('4 April 2000')
  expect(box.querySelector('[role=status]')!.textContent).toBe('Corrected.')
})

it('the boxes are called by what they are for: the heading over the date has its name already', () => {
  const { group, name } = groupOf(boxes(box).day)
  expect(group.querySelector('legend')!.textContent).toBe('Correct date')
  expect(name).toMatch(/correct date of birth/i)
})
