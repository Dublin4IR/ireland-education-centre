import { Window } from 'happy-dom'
import type { Payload } from 'payload'
import type { ReactElement, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, vi } from 'vitest'
import { newEmail, newAccount, PASSWORD } from './accounts.helpers'
import { putDay } from './birthDate.helpers'
import { enter } from './typedText.helpers'
import { Browser } from './http' // before anything from src, see the trap in its file
import AccountLayout from '../src/app/(frontend)/account/layout'
import StudentLayout from '../src/app/(frontend)/account/(student)/layout'
import HomePage from '../src/app/(frontend)/account/(student)/page'
import ApplicationsPage from '../src/app/(frontend)/account/(student)/applications/page'
import ApplicationPage from '../src/app/(frontend)/account/(student)/applications/[id]/page'
import NewApplicationPage from '../src/app/(frontend)/account/(student)/applications/new/page'
import ConsultationsPage from '../src/app/(frontend)/account/(student)/consultations/page'
import DocumentsPage from '../src/app/(frontend)/account/(student)/documents/page'
import MessagesPage from '../src/app/(frontend)/account/(student)/messages/page'
import ProfilePage from '../src/app/(frontend)/account/(student)/profile/page'
import SavedPage from '../src/app/(frontend)/account/(student)/saved/page'
import ConfirmPage from '../src/app/(frontend)/account/confirm/page'
import ConfirmEmailChangePage from '../src/app/(frontend)/account/confirm-email-change/page'
import ForgotPasswordPage from '../src/app/(frontend)/account/forgot-password/page'
import ResetPasswordPage from '../src/app/(frontend)/account/reset-password/page'
import SignInPage from '../src/app/(frontend)/account/sign-in/page'
import SignUpPage from '../src/app/(frontend)/account/sign-up/page'
import StaffOnlyPage from '../src/app/(frontend)/account/staff-only/page'
import CompanyHome from '../src/app/(frontend)/account/company/page'
import CompanyMembers from '../src/app/(frontend)/account/company/members/page'
import CompanyAccept from '../src/app/(frontend)/account/company/accept/page'
import CompanySettings from '../src/app/(frontend)/account/company/settings/page'

// The test files start with:
//   vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
//   vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
//   vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))

type Page = (props: never) => ReactNode | Promise<ReactNode>
const OPEN: Record<string, Page> = {
  '/account/sign-up': SignUpPage,
  '/account/confirm': ConfirmPage,
  '/account/sign-in': SignInPage,
  '/account/forgot-password': ForgotPasswordPage,
  '/account/reset-password': ResetPasswordPage,
  '/account/confirm-email-change': ConfirmEmailChangePage,
}
const STUDENT: Record<string, Page> = {
  '/account': HomePage,
  '/account/profile': ProfilePage,
  '/account/saved': SavedPage,
  '/account/applications': ApplicationsPage,
  '/account/applications/new': NewApplicationPage,
  '/account/consultations': ConsultationsPage,
  '/account/messages': MessagesPage,
  '/account/documents': DocumentsPage,
}
// Company pages (M10): outside the student group, so without its layout. The invite page needs no sign-in.
const COMPANY: Record<string, Page> = {
  '/account/company': CompanyHome,
  '/account/company/members': CompanyMembers,
  '/account/company/accept': CompanyAccept,
  '/account/company/settings': CompanySettings,
  '/account/staff-only': StaffOnlyPage, // for students too, and like these outside their group
}
export const openPages = Object.keys(OPEN)
export const studentPages = Object.keys(STUDENT)

export type Seen = { page: ReactElement; redirect?: undefined; status: 200 } | { page?: undefined; redirect: string; status: 307 } | { page?: undefined; redirect?: undefined; status: 404 }
// The real page function in its real layouts, as the browser asks for it.
export const ask = async (browser: Browser, address: string): Promise<Seen> => {
  const { pathname, searchParams } = new URL(address, 'http://localhost:3000')
  const query: Record<string, string | string[]> = {}
  for (const key of searchParams.keys()) {
    const all = searchParams.getAll(key)
    query[key] = all.length > 1 ? all : all[0]
  }
  const id = STUDENT[pathname] ? undefined : pathname.match(/^\/account\/applications\/([^/]+)$/)?.[1]
  const page = OPEN[pathname] ?? STUDENT[pathname] ?? COMPANY[pathname] ?? (id && ApplicationPage)
  if (!page) throw new Error(`no page at ${pathname}`)
  try {
    const body = await browser.visit(async () => page({ params: Promise.resolve({ id }), searchParams: Promise.resolve(query) } as never))
    // The layout is an async server component, so it is run here, as Next does, and not by React's test renderer.
    const inner = OPEN[pathname] || COMPANY[pathname] ? body : await browser.visit(() => StudentLayout({ children: body }))
    return { status: 200, page: await browser.visit(() => AccountLayout({ children: inner })) }
  } catch (error) {
    const digest = String((error as { digest?: string }).digest)
    if (digest.startsWith('NEXT_REDIRECT')) return { status: 307, redirect: digest.split(';').slice(2, -2).join(';') }
    if (digest === 'NEXT_HTTP_ERROR_FALLBACK;404') return { status: 404 }
    throw error
  }
}
export const htmlOf = async (browser: Browser, address: string): Promise<string> => {
  const seen = await ask(browser, address)
  if (!seen.page) throw new Error(`${address}: ${seen.status} ${seen.redirect ?? ''}`)
  return `<!DOCTYPE html><html lang="en"><body>${renderToStaticMarkup(seen.page)}</body></html>`
}

export const studentBrowser = async (payload: Payload, more: object = {}) => {
  const email = newEmail()
  const { id } = await newAccount(payload, { email, ...more })
  const browser = new Browser()
  expect((await browser.send('POST', '/accounts/login', { email, password: PASSWORD })).status).toBe(200)
  const post = async (path: string, body: unknown) => {
    const answer = await browser.send('POST', path, body)
    if (answer.status !== 200) throw new Error(`${path}: ${answer.status} ${JSON.stringify(answer.body)}`)
    return answer.body as Record<string, string>
  }
  return Object.assign(browser, { id, email, post })
}

// A window with the real page in it: React runs, forms are filled in and pressed, and `fetch` goes to the real endpoints.
export const openWindow = async () => {
  const window = new Window({ url: 'http://localhost:3000/account' })
  const assign = vi.fn()
  window.location.assign = assign
  Object.assign(window, { confirm: () => true })
  for (const name of ['window', 'document', 'location', 'sessionStorage', 'localStorage', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement', 'HTMLSelectElement', 'HTMLFormElement', 'HTMLIFrameElement', 'Node', 'FormData'] as const) vi.stubGlobal(name, name === 'window' ? window : window[name])
  const { createRoot } = await import('react-dom/client')
  let root: ReturnType<typeof createRoot> | undefined
  let browser = new Browser()
  const sent: string[] = []
  const bodies: Record<string, unknown>[] = [] // of the calls in `sent`
  const instead = new Map<RegExp, (path: string) => Promise<Response>>()
  const answers: (((path: string) => Promise<Response>) | undefined)[] = [] // undefined: the real one
  vi.stubGlobal('fetch', async (url: string, init: { method: string; body: string; headers?: Record<string, string> } = { method: 'GET', body: undefined as never }) => {
    // A page of ours, with the status Next gives it.
    if (!url.startsWith('/api/')) {
      const seen = await ask(browser, url).catch(() => ({ status: 500, redirect: undefined }))
      return Object.defineProperty(new Response(null, { status: seen.redirect ? 200 : seen.status }), 'redirected', { value: Boolean(seen.redirect) })
    }
    sent.push(`${init.method} ${url.slice(4)}`)
    bodies.push(typeof init.body === 'string' ? JSON.parse(init.body) : {})
    for (const [path, answer] of instead) if (path.test(url)) return answer(url)
    return answers.shift()?.(url) ?? browser.fetch(init.method, url.slice(4), init.body, init.headers)
  })
  const $ = <T extends HTMLElement = HTMLElement>(selector: string, at = 0): T => {
    const found = window.document.querySelectorAll(selector)[at]
    if (!found) throw new Error(`${selector} is not on the page: ${window.document.body.textContent}`)
    return found as unknown as T
  }
  const button = (name: string) => {
    const found = [...window.document.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === name)
    if (!found) throw new Error(`no button "${name}": ${window.document.body.textContent}`)
    return found as unknown as HTMLButtonElement
  }
  // One page after another in the same tab. The modules are not loaded again, as a real browser would (typedText.helpers.tsx does).
  const show = async (address: string, make: () => Promise<ReactNode>) => {
    if (root) window.dispatchEvent(new window.Event('pagehide'))
    root?.unmount()
    root = undefined
    const page = await make()
    window.happyDOM.setURL(`http://localhost:3000${address}`)
    assign.mockClear()
    sent.length = bodies.length = 0
    instead.clear()
    window.document.body.innerHTML = '<div></div>'
    root = createRoot($('div'))
    root.render(page)
    await vi.waitFor(() => $('h1'))
    await new Promise((r) => setTimeout(r)) // React runs the effects (the warning on leaving) just after it draws
  }
  return {
    window,
    assign,
    sent,
    bodies,
    $,
    button,
    // The next calls get these answers in place of the real ones.
    answerWith: (...next: typeof answers) => void answers.push(...next),
    text: () => window.document.body.textContent,
    // Calls to these addresses get this answer until the next page, whatever else the page asks for.
    answerAt: (path: RegExp, answer: (path: string) => Promise<Response>) => void instead.set(path, answer),
    open: async (as: Browser, address: string) => {
      browser = as
      await show(address, async () => {
        const seen = await ask(as, address)
        if (!seen.page) throw new Error(`${address}: ${seen.status} ${seen.redirect ?? ''}`)
        return seen.page
      })
    },
    // A page that is not one of the account pages, such as a staff screen.
    show: async (as: Browser, address: string, make: () => Promise<ReactNode>) => {
      browser = as
      await show(address, make)
    },
    asks: () => {
      const event = new window.Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    },
    // What the browser keeps, also what is written while the page goes away.
    stored: () => {
      window.dispatchEvent(new window.Event('pagehide'))
      return JSON.stringify([window.sessionStorage, window.localStorage].map((s) => Array.from({ length: s.length }, (_, i) => s.getItem(s.key(i)!))))
    },
    // Something that is not a page of ours, such as a part of a staff screen. Its calls go out as this person.
    showPart: async (as: Browser, node: ReactNode) => {
      browser = as
      root?.unmount()
      sent.length = 0
      window.document.body.innerHTML = '<div></div>'
      root = createRoot($('div'))
      root.render(node)
      await new Promise((r) => setTimeout(r, 20))
    },
    // The page read again in place, as `router.refresh()` does.
    redraw: async (address: string) => {
      const here = root
      const { page } = await ask(browser, address)
      if (here && here === root) here.render(page) // or the test has gone on to the next page
      await new Promise((r) => setTimeout(r, 50))
    },
    fill: (values: Record<string, string | boolean>, form = '') => {
      for (const [name, value] of Object.entries(values)) {
        if (name === 'dateOfBirth') putDay($('form'), value as string) // three boxes (B1)
        else enter(window, $<HTMLInputElement>(`${form} [name="${name}"]`), value)
      }
    },
    press: (name: string) => button(name).click(),
    // Where the page goes after the press.
    goes: async () => {
      await vi.waitFor(() => expect(assign, window.document.body.textContent).toHaveBeenCalled(), 10_000)
      return assign.mock.lastCall![0] as string
    },
    says: (what: string | RegExp) => vi.waitFor(() => expect(window.document.body.textContent).toMatch(what), 10_000),
    close: async () => {
      root?.unmount()
      root = undefined
      await window.happyDOM.close()
      vi.unstubAllGlobals()
    },
  }
}
