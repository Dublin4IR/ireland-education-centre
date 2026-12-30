import { Window } from 'happy-dom'
import type { ReactNode } from 'react'
import { renderToString } from 'react-dom/server'
import { expect, vi } from 'vitest'
import type * as FormModule from '../src/app/(frontend)/account/_lib/Form'
import type * as FormsModule from '../src/app/(frontend)/account/_lib/forms'

// One browser tab for the forms of the account pages, with a fake server. Every `load` is a real page load: a new window
// and freshly loaded modules, so only what the browser keeps for a tab (sessionStorage) or a site (localStorage) comes along.
// The test file mocks next/navigation: vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }))
export type Box = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
type Modules = typeof FormsModule & Pick<typeof FormModule, 'ForStudent'>
export type Page = (m: Modules) => ReactNode
type Call = { path: string; method: string; body: Record<string, unknown> }
type Kind = 'sessionStorage' | 'localStorage'

export const wait = (ms = 25) => new Promise((done) => setTimeout(done, ms))

// As a person does it: the value changes and the browser tells the page. Through the prototype, or React hears nothing.
export const enter = (window: Window, box: Box, value: string | boolean) => {
  if (typeof value === 'boolean') {
    if ((box as HTMLInputElement).checked !== value) box.click()
    return
  }
  let proto = Object.getPrototypeOf(box)
  while (!Object.hasOwn(proto, 'value')) proto = Object.getPrototypeOf(proto)
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(box, value)
  for (const type of ['input', 'change']) box.dispatchEvent(new window.Event(type, { bubbles: true }) as unknown as Event)
}

// The words tied to a box: its own error or hint, or what the browser would say.
export const wordsAt = (box: Box) =>
  [box.validationMessage, ...(box.getAttribute('aria-describedby') ?? '').split(' ').map((id) => (id && box.ownerDocument.getElementById(id)?.textContent) || '')].filter(Boolean).join(' ')

// The numbers next to a box, from the nearest part of the page that names its limit. Null: no limit is shown.
export const countAt = (box: Box, max: number): number | null => {
  for (let at = box.parentElement; at; at = at.parentElement) {
    if (at.querySelectorAll('textarea').length > 1) break // that would be the count of another box
    const copy = at.cloneNode(true) as HTMLElement
    for (const typed of copy.querySelectorAll('textarea, input, select')) typed.remove()
    const numbers = [...copy.textContent!.matchAll(/\d[\d,]*/g)].map((m) => Number(m[0].replaceAll(',', '')))
    if (numbers.includes(max)) return numbers.find((n) => n !== max) ?? max
    if (at.localName === 'form') break
  }
  return null
}

// What a screen reader is told by itself.
export const spoken = (root: ParentNode) =>
  [...root.querySelectorAll('[role=status], [role=alert], [role=log], output, [aria-live]:not([aria-live=off])')].map((e) => e.textContent).join('|')

export const newTab = () => {
  const kept: Record<Kind, [string, string][]> = { sessionStorage: [], localStorage: [] }
  const calls: Call[] = []
  const errors: unknown[] = []
  let server: (call: Call) => Response | Promise<Response> = () => Response.json({ message: 'Done.' })
  let session: 'ended' | 'other' = 'ended'
  let broken: ((real: Storage) => Storage) | undefined
  let window!: Window
  let root: { unmount: () => void } | undefined
  let assign = vi.fn()
  const consoleError = vi.spyOn(console, 'error').mockImplementation((...e) => void errors.push(e))

  const storage = (kind: Kind) => window[kind] as unknown as Storage
  const entries = (kind: Kind) => Array.from({ length: storage(kind).length }, (_, i) => [storage(kind).key(i)!, storage(kind).getItem(storage(kind).key(i)!)!] as [string, string])
  const $ = <T extends Element = HTMLElement>(selector: string, at = 0) => {
    const found = window.document.querySelectorAll(selector)[at]
    if (!found) throw new Error(`${selector} is not on the page: ${window.document.body.textContent}`)
    return found as unknown as T
  }
  const button = (name: string) => {
    const found = [...window.document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)
    if (!found) throw new Error(`no button "${name}"`)
    return found as unknown as HTMLButtonElement
  }
  // Reload, a link or closing: the browser tells the page, then the window is gone. React cleans up nothing.
  const hide = () => {
    window.dispatchEvent(new window.Event('pagehide'))
    if (!broken) for (const kind of ['sessionStorage', 'localStorage'] as const) kept[kind] = entries(kind)
  }
  const leave = async () => {
    if (!root) return
    hide()
    root.unmount()
    await wait(0)
    await window.happyDOM.close()
    root = undefined
  }

  const load = async (page: Page, { as = 'student-a', fromServer = false }: { as?: string; fromServer?: boolean } = {}) => {
    await leave()
    vi.unstubAllGlobals()
    window = new Window({ url: 'http://localhost:3000/account/here' })
    for (const kind of ['sessionStorage', 'localStorage'] as const) {
      for (const [key, value] of kept[kind]) storage(kind).setItem(key, value)
      if (broken) Object.defineProperty(window, kind, { configurable: true, value: broken(storage(kind)) })
    }
    assign = vi.fn()
    window.location.assign = assign
    Object.assign(window, { confirm: () => true })
    window.addEventListener('error', (e) => void errors.push(e))
    const names = ['window', 'document', 'location', 'sessionStorage', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLFormElement', 'HTMLIFrameElement', 'Node', 'FormData', 'Event'] as const
    const stub = () => {
      for (const name of names) vi.stubGlobal(name, name === 'window' ? window : window[name as 'document'])
    }
    stub()
    vi.stubGlobal('fetch', async (url: string, init?: { method?: string; body?: unknown }) => {
      if (!url.startsWith('/api/')) return Object.defineProperty(new Response(null, { status: 200 }), 'redirected', { value: session === 'other' })
      const call = { path: url.slice(4), method: init?.method ?? 'GET', body: typeof init?.body === 'string' ? JSON.parse(init.body) : {} }
      calls.push(call)
      return server(call)
    })
    vi.resetModules()
    const [forms, form] = [await import('../src/app/(frontend)/account/_lib/forms'), await import('../src/app/(frontend)/account/_lib/Form')]
    const { createRoot, hydrateRoot } = await import('react-dom/client')
    const whole = (
      <>
        <form.ForStudent id={as} />
        {page({ ...forms, ForStudent: form.ForStudent })}
      </>
    )
    window.document.body.innerHTML = '<div></div>'
    if (fromServer) {
      for (const name of names) vi.stubGlobal(name, undefined) // the server has none of them
      const html = renderToString(whole)
      stub()
      $('div').innerHTML = html
      root = hydrateRoot($('div'), whole, { onRecoverableError: (e) => void errors.push(e) })
    } else {
      const made = createRoot($('div'))
      made.render(whole)
      root = made
    }
    await vi.waitFor(() => expect($<HTMLButtonElement>('button').disabled).toBe(false))
    await wait()
  }

  return {
    calls,
    errors,
    load,
    leave,
    hide,
    $,
    button,
    get assign() {
      return assign
    },
    get document() {
      return window.document as unknown as Document
    },
    box: (name: string, at = 0) => $<Box>(`[name="${name}"]`, at),
    enter: (box: Box, value: string) => enter(window, box, value),
    type: async (values: Record<string, string | boolean>, at = 0) => {
      for (const [name, value] of Object.entries(values)) enter(window, $<Box>(`[name="${name}"]`, at), value)
      await wait()
    },
    press: async (name: string) => {
      button(name).click()
      await wait()
    },
    text: () => window.document.body.textContent ?? '',
    // Whether the browser would ask before the page goes away.
    asks: () => {
      const event = new window.Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    },
    // Everything the browser keeps, also what is written while the page goes away.
    stored: () => {
      if (window && root) hide()
      return JSON.stringify([kept.sessionStorage, kept.localStorage])
    },
    storedForSite: () => JSON.stringify(kept.localStorage),
    // Changes what is kept, as somebody with the browser's tools could.
    tamper: async (change: (value: string, key: string) => string) => {
      await leave()
      kept.sessionStorage = kept.sessionStorage.map(([key, value]) => [key, change(value, key)])
    },
    answer: (how: typeof server) => void (server = how),
    session: (state: typeof session) => void (session = state),
    breakStorage: (how: typeof broken) => void (broken = how),
    close: async () => {
      await leave()
      consoleError.mockRestore()
      vi.unstubAllGlobals()
    },
  }
}

export const refusal = (status: number, message = 'x', errors: { path: string; message: string }[] = []) =>
  Response.json({ errors: [{ message, ...(errors.length && { data: { errors } }) }] }, { status })
export const lost = () => Promise.reject(new TypeError('Failed to fetch'))

// As Chrome's translator does it: every text goes into <font><font>. `replace`: a new text takes the place of the old one.
export const translate = (document: Document, how: 'wrap' | 'replace') => {
  const walk = document.createTreeWalker(document.body, 4) // texts
  const texts: Text[] = []
  while (walk.nextNode()) texts.push(walk.currentNode as Text)
  for (const old of texts) {
    if (old.parentElement!.closest('script, style, textarea, font')) continue
    if (how === 'replace') {
      old.replaceWith(document.createTextNode(old.data))
      continue
    }
    const [outer, inner] = [document.createElement('font'), document.createElement('font')]
    outer.append(inner)
    inner.textContent = old.data
    old.replaceWith(outer)
  }
}
