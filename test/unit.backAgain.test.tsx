// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BackAgain } from '../src/components/BackAgain'

// Back and Forward in /admin (C1, A6), with a history that is played: the browser moves first and tells afterwards.
const { modal, shown } = vi.hoisted(() => ({ modal: { closeModal: vi.fn(), openModal: vi.fn() }, shown: { path: '' } }))
vi.mock('next/navigation', () => ({ usePathname: () => shown.path }))
vi.mock('@payloadcms/ui', () => ({
  ConfirmationModal: ({ onConfirm }: { onConfirm: () => void }) => <button type="button" onClick={onConfirm}>leave</button>,
  useModal: () => ({ ...modal }), // a new one each time, as from Payload
  useTranslation: () => ({ t: (key: string) => key }),
}))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const [LIST, ENTRY, VERSIONS] = ['/admin/collections/pages', '/admin/collections/pages/1', '/admin/collections/pages/1/versions']
let box: HTMLElement
let root: Root
let unsaved: boolean
let entries: { path: string; state: unknown }[]
let navigation: EventTarget & { currentEntry: { index: number } }
const next = vi.fn() // Next's own listener: whatever it hears changes the screen
const leave = (event: Event) => unsaved && event.preventDefault() // Payload's, while the form has unsaved text
const reload = vi.fn()
const draw = () => act(async () => root.render(<BackAgain>page</BackAgain>))
const go = (by: number) => {
  navigation.currentEntry = { index: navigation.currentEntry.index + by }
  const { path, state } = entries[navigation.currentEntry.index]
  ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL(`http://localhost:3000${path}`)
  navigation.dispatchEvent(new Event('currententrychange'))
  window.dispatchEvent(new PopStateEvent('popstate', { state }))
}
const start = async (at: number, listState: unknown = { __NA: true }) => {
  entries = [{ path: LIST, state: listState }, { path: ENTRY, state: { __NA: true } }, { path: VERSIONS, state: { __NA: true } }]
  navigation = Object.assign(new EventTarget(), { currentEntry: { index: at } })
  vi.stubGlobal('navigation', navigation)
  go(0)
  shown.path = entries[at].path
  await draw()
  window.addEventListener('popstate', next)
  window.addEventListener('beforeunload', leave)
  next.mockClear()
}
beforeEach(() => {
  unsaved = false
  vi.clearAllMocks()
  vi.spyOn(window.history, 'go').mockImplementation((by = 0) => go(by))
  vi.spyOn(window.location, 'reload').mockImplementation(reload)
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  window.removeEventListener('popstate', next)
  window.removeEventListener('beforeunload', leave)
  box.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
const path = () => window.location.pathname

it.each([['Back', -1, LIST], ['Forward', 1, VERSIONS]])('%s with unsaved text asks first, again and again, and goes on only after "leave"', async (_, by, there) => {
  await start(1)
  unsaved = true
  for (const time of [1, 2, 3]) {
    go(by)
    expect([path(), next.mock.calls.length, modal.openModal.mock.calls.length], `time ${time}`).toEqual([ENTRY, 0, time])
    await draw() // a window that opens draws everything again
  }
  await act(async () => box.querySelector('button')!.click())
  expect([path(), next.mock.calls.length, modal.openModal.mock.calls.length]).toEqual([there, 1, 3])
  expect(reload).not.toHaveBeenCalled()
  // And on the page after that, the same once more.
  shown.path = there
  await draw()
  go(-by)
  expect([path(), modal.openModal.mock.calls.length]).toEqual([there, 4])
})

it('nothing unsaved: no question', async () => {
  await start(1)
  go(-1)
  expect([path(), next.mock.calls.length]).toEqual([LIST, 1])
  expect(modal.openModal).not.toHaveBeenCalled()
})

it('a list that was opened by its address is loaded anew, after one question and not two (A6)', async () => {
  await start(1, null)
  go(-1)
  expect(reload).toHaveBeenCalledTimes(1)
  go(1)
  unsaved = true
  go(-1)
  expect([path(), reload.mock.calls.length, modal.openModal.mock.calls.length]).toEqual([ENTRY, 1, 1])
  await act(async () => box.querySelector('button')!.click())
  expect([path(), reload.mock.calls.length]).toEqual([LIST, 2])
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true })), 'the browser has nothing to ask').toBe(true)
})

it('a link inside one page is no leaving', async () => {
  await start(1)
  unsaved = true
  entries.push({ path: `${ENTRY}#top`, state: null })
  go(2)
  expect(modal.openModal).not.toHaveBeenCalled()
  expect(reload).not.toHaveBeenCalled()
})

it('a browser that does not say which way it went: Back is undone all the same', async () => {
  await start(1)
  const moves = navigation
  vi.stubGlobal('navigation', undefined)
  await act(async () => root.unmount())
  root = createRoot(box)
  await draw()
  unsaved = true
  navigation = moves
  go(-1)
  expect([path(), modal.openModal.mock.calls.length]).toEqual([ENTRY, 1])
})
