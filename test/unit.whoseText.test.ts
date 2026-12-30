import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as Typed from '../src/typed'

// Whose text is it (src/typed.ts)? One browser with several tabs: they share localStorage, each has its own sessionStorage, and
// every page that is loaded has its own copy of the module, as in a real browser. The forms on top: integration.typedTextRepair.test.tsx.
type Html = { who: string; login: number }
type Doc = { typed: typeof Typed; page?: Typed.Page; html: Html }
const storage = (kept = new Map<string, string>()) => ({
  getItem: (key: string) => kept.get(key) ?? null,
  setItem: (key: string, value: string) => void kept.set(key, value),
  removeItem: (key: string) => void kept.delete(key),
})
let localStorage: ReturnType<typeof storage>
beforeEach(() => void (localStorage = storage()))
afterAll(() => void vi.unstubAllGlobals())
const newTab = () => ({ sessionStorage: storage() })
type Tab = ReturnType<typeof newTab>
const inTab = (tab: Tab) => vi.stubGlobal('window', { localStorage, sessionStorage: tab.sessionStorage })
const load = async (tab: Tab): Promise<typeof Typed> => {
  inTab(tab)
  vi.resetModules()
  return import('../src/typed')
}
const start = async (tab: Tab, html: Html): Promise<Doc> => {
  const typed = await load(tab)
  return { typed, html, page: typed.arrive(html.who, html.login) }
}
const state = (doc: Doc) => doc.typed.hereOn(doc.page)

describe('a page goes by the mark it started with', () => {
  const A = { who: 'a', login: 1000 }
  const B = { who: 'b', login: 2000 }
  const A2 = { who: 'a', login: 3000 }
  const signIn = async ({ who, login }: Html) => (await load(newTab())).signedIn(who, login)

  it('somebody else was here: closed for good, also when its owner is back; what was typed before comes back after a reload', async () => {
    const tab = newTab()
    const old = await start(tab, A)
    old.typed.keepTyped(old.page, 'message', { body: 'from a' })
    await signIn(B)
    inTab(tab)
    expect(state(old)).toBe('closed')
    await signIn(A2)
    inTab(tab)
    expect(state(old)).toBe('closed')
    old.typed.keepTyped(old.page, 'message', { body: 'from b' })
    expect(old.typed.typedAt(old.page, 'message')).toEqual({})
    const again = await start(tab, A2)
    expect(state(again)).toBe('mine')
    expect(again.typed.typedAt(again.page, 'message')).toEqual({ body: 'from a' })
  })

  it('the same person signs in again: nothing closes', async () => {
    const tab = newTab()
    const doc = await start(tab, A)
    await signIn(A2)
    inTab(tab)
    expect(state(doc)).toBe('mine')
  })

  it('signed out: shut until the same person is back, and closed when somebody else comes', async () => {
    const tab = newTab()
    const doc = await start(tab, A)
    const other = await start(newTab(), A)
    other.typed.signedOut(A.login)
    inTab(tab)
    expect(state(doc)).toBe('out')
    doc.typed.keepTyped(doc.page, 'message', { body: 'from a passer-by' })
    expect(tab.sessionStorage.getItem('iec-typed')).toBeNull()
    await signIn(A2)
    inTab(tab)
    expect(state(doc)).toBe('mine')
    await signIn(B)
    inTab(tab)
    expect(state(doc)).toBe('closed')
  })

  it('a page older than the mark is old, once: asked for anew it counts, whatever the times say', async () => {
    await signIn(B)
    const tab = newTab()
    const late = await start(tab, A)
    expect(late.page!.old).toBe(true)
    expect(state(late)).toBe('closed')
    // Two parts of one page ask, as on a staff page: both get the same answer.
    expect(late.typed.arrive(A.who, A.login).old).toBe(true)
    const anew = await start(tab, A) // two sign-ins crossed, or the clock of the server went back
    expect(state(anew)).toBe('mine')
  })

  it('somebody signed in, but the answer did not say who: every page that is open is closed, and theirs is theirs', async () => {
    const tab = newTab()
    const old = await start(tab, A)
    const theirs = newTab()
    ;(await load(theirs)).signedIn('')
    inTab(tab)
    expect(state(old)).toBe('closed')
    expect(state(await start(theirs, B))).toBe('mine')
    inTab(tab)
    expect(state(old)).toBe('closed')
  })

  it('signed out while a page was on its way, which knows of a newer login on a phone: old, once', async () => {
    const other = await start(newTab(), A)
    other.typed.signedOut(A.login)
    const tab = newTab()
    const phone = { who: 'a', login: 5000 }
    expect((await start(tab, phone)).page!.old).toBe(true)
    expect(state(await start(tab, phone))).toBe('mine') // asked for anew and still signed in
  })

  it.each(['', 'rubbish', 'null', '5', '[]', '{"who":5,"since":"x"}', '{"__proto__":{"who":"x"}}', '['.repeat(20_000)])('rubbish in place of the mark is no mark: %.30s', async (mark) => {
    localStorage.setItem('iec-here', mark)
    expect(state(await start(newTab(), A))).toBe('mine')
  })

  it('storage that is switched off or full closes nothing, and nothing goes round', async () => {
    const denied = () => {
      throw new Error('denied')
    }
    vi.resetModules()
    vi.stubGlobal('window', { get localStorage() { return denied() }, get sessionStorage() { return denied() } })
    let typed: typeof Typed = await import('../src/typed')
    expect(typed.hereOn(typed.arrive('a', 1))).toBe('mine')
    typed.signedOut(1)
    // The mark of somebody else cannot be replaced: it goes. And a tab that cannot remember that it asked does not ask.
    await signIn(B)
    localStorage.setItem = denied
    const tab = newTab()
    typed = await load(tab)
    expect(typed.hereOn(typed.arrive('a', 3000))).toBe('mine')
    localStorage = storage()
    await signIn(B)
    tab.sessionStorage.setItem = denied
    typed = await load(tab)
    expect(typed.arrive('a', 1000).old).toBeUndefined()
  })

  it('the time of the login is the newest one the page knows of', async () => {
    const { loginOf } = await load(newTab())
    expect(loginOf({ sessions: [{ createdAt: '2026-01-02T00:00:00.000Z' }, { createdAt: new Date('2026-01-03') }, {}] })).toBe(Date.parse('2026-01-03'))
    for (const none of [null, undefined, {}, { sessions: null }, { sessions: [] }, { sessions: [{ createdAt: 'x' }] }]) expect(loginOf(none)).toBeUndefined()
  })
})

// Three people, three tabs, any order of events. A text carries the names of all who typed in it.
describe('whatever happens in whatever order', () => {
  const play = async (seed: number) => {
    localStorage = storage()
    let n = seed
    const pick = <T,>(of: readonly T[]): T => of[(n = (n * 48271) % 2147483647) % of.length]
    let clock = 1000 // of the server
    let session: Html | undefined
    let human = 'x' // at the keyboard; `x` never signs in
    const tabs = [0, 1, 2].map(() => ({ ...newTab(), doc: undefined as (Omit<Doc, 'typed'> & { typed?: typeof Typed; box: string }) | undefined }))
    const log: string[] = []
    const kept = (tab: Tab) => JSON.parse(tab.sessionStorage.getItem('iec-typed') ?? 'null') as { who: string; places: { form: { texts: { box: string } } } } | null

    const ask = (tab: (typeof tabs)[0]) => void (tab.doc = session && { html: session, box: '' })
    const scripts = async (tab: (typeof tabs)[0], tries = 0): Promise<void> => {
      const { doc } = tab
      if (!doc || doc.typed) return
      Object.assign(doc, await start(tab, doc.html))
      if (doc.page!.old) {
        expect(tries, `goes round: ${log.join(', ')}`).toBeLessThan(2)
        ask(tab)
        return scripts(tab, tries + 1)
      }
      doc.box ||= doc.typed!.typedAt(doc.page, 'form').box ?? ''
      if (doc.box) doc.typed!.keepTyped(doc.page, 'form', { box: doc.box })
    }
    const events = {
      ask: async (tab: (typeof tabs)[0]) => ask(tab),
      scripts,
      type: async (tab: (typeof tabs)[0]) => {
        const { doc } = tab
        if (!doc) return
        inTab(tab)
        if (doc.typed && doc.typed.hereOn(doc.page) !== 'mine') return
        doc.box += human
        doc.typed?.keepTyped(doc.page, 'form', { box: doc.box })
      },
      signIn: async (tab: (typeof tabs)[0]) => {
        human = pick(['a', 'b', 'c'])
        session = { who: human, login: ++clock }
        tab.doc = undefined
        ;(await load(tab)).signedIn(human, clock)
      },
      // As staff, or by a link: only the page that follows tells.
      signInByPage: async (tab: (typeof tabs)[0]) => {
        human = pick(['a', 'b', 'c'])
        session = { who: human, login: ++clock }
        ask(tab)
        await scripts(tab)
      },
      signOut: async (tab: (typeof tabs)[0]) => {
        if (!session) return
        ask(tab)
        await scripts(tab)
        tab.doc!.typed!.signedOut(tab.doc!.html.login)
        tab.doc = session = undefined
        human = 'x'
      },
      loginEnds: async () => void (session = undefined), // the same person stays
      serverClockBack: async () => void (clock -= pick([0, 0, 0, 1])),
    }
    for (let i = 0; i < 40; i++) {
      const name = pick(['ask', 'scripts', 'scripts', 'type', 'type', 'type', 'signIn', 'signInByPage', 'signOut', 'loginEnds', 'serverClockBack'] as const)
      const at = pick([0, 1, 2])
      log.push(`${name} ${at}`)
      await events[name](tabs[at])
      log[log.length - 1] += ` (${human})`
      for (const tab of tabs) {
        const texts = kept(tab)
        const story = `seed ${seed}: ${log.join(', ')}`
        if (texts) expect(new Set(texts.places.form.texts.box), story).toEqual(new Set(texts.who))
        inTab(tab)
        const { doc } = tab
        if (doc?.typed && doc.box && doc.typed.hereOn(doc.page) === 'mine') expect(new Set(doc.box), story).toEqual(new Set(doc.html.who))
      }
      // Whoever has just signed in can type on a new page at once.
      if (session && session.who === human && i % 10 === 0) {
        const doc = await start(newTab(), session)
        expect(doc.page!.old || state(doc) === 'mine').toBe(true)
      }
    }
  }
  it('nobody is given, and nothing is kept as, the text of another', async () => {
    for (let seed = 1; seed <= 400; seed++) await play(seed)
  })
})
