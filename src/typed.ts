// What somebody typed and did not save yet, kept in this browser tab only (sessionStorage), for the student forms and the
// staff reply. All of it belongs to one person, by the id of the login: it is gone as soon as another one is seen here, when
// it is saved or sent, when the person signs out, and 24 hours after the last key. Only texts and choices come in here,
// never a password, a file or a tick. A browser that keeps nothing, or holds rubbish, is as if nothing was kept.
//
// Whose page is it? One mark for the whole browser (localStorage) says who is here and since when: `since` changes only when
// somebody else comes, never when the same person signs in again. A page goes by the mark it started with. Is there another
// one now, somebody else was here in between, and the page is closed for good, also when its owner is back. All times are
// logins by the server's clock, so the clock of this computer does not count.
const TYPED = 'iec-typed'
const HERE = 'iec-here'
const ASKED = 'iec-asked'
const DAY = 24 * 60 * 60 * 1000

type Texts = Record<string, string> // by the name of the box
type Places = Record<string, { at: number; texts: Texts }> // by the form, such as `application/<id>`
type Here = 'mine' | 'out' | 'closed'
// `left`: the newest login that ended by signing out. `out`: nobody has signed in since.
type Mark = { who: string; since: number; left?: number; out?: boolean }
export type Page = { who: string; since: number; login?: number; old?: boolean }

const get = (storage: 'localStorage' | 'sessionStorage', key: string): string | null => {
  try {
    return window[storage].getItem(key)
  } catch {
    return null // switched off
  }
}
const put = (storage: 'localStorage' | 'sessionStorage', key: string, value: string | null): boolean => {
  try {
    if (value === null) window[storage].removeItem(key)
    else window[storage].setItem(key, value)
    return true
  } catch {
    return false // switched off or full
  }
}
const parsed = (text: string | null): Record<string, unknown> => {
  try {
    return Object(JSON.parse(text ?? 'null')) as Record<string, unknown>
  } catch {
    return {}
  }
}
const markOf = (text: string | null): Mark | undefined => {
  const mark = parsed(text)
  return typeof mark.who === 'string' && typeof mark.since === 'number' ? (mark as Mark) : undefined
}

// The mark this tab had when it asked for this page anew: the page is younger than that mark, whatever the clocks say.
const asked = get('sessionStorage', ASKED)

const read = (who: string): Places => {
  const kept = parsed(get('sessionStorage', TYPED))
  if (kept.who !== who) return {}
  const young = (at: unknown) => typeof at === 'number' && Date.now() - at >= 0 && Date.now() - at < DAY
  return Object.fromEntries(Object.entries(Object(kept.places) as Places).filter(([, place]) => young(place?.at)))
}
const write = (who: string, places: Places): void =>
  void put('sessionStorage', TYPED, Object.keys(places).length ? JSON.stringify({ who, places }) : null)

// The newest login that a page or an answer of the server knows of.
export const loginOf = (user: { sessions?: { createdAt?: string | Date | null }[] | null } | null | undefined): number | undefined =>
  Math.max(0, ...(user?.sessions ?? []).map((s) => new Date(s.createdAt ?? 0).getTime() || 0)) || undefined

export const forgetTyped = (): void => void put('sessionStorage', TYPED, null)

// This person is here now, for certain. What is not theirs, or too old, goes.
export const signedIn = (who: string, login?: number): Page => {
  const before = markOf(get('localStorage', HERE))
  const mark: Mark = before?.who === who ? { ...before, out: undefined } : { who, since: Math.max(login ?? 0, (before?.since ?? 0) + 1) }
  // A mark that cannot be changed must not stay: it would close every page of this person.
  if (!put('localStorage', HERE, JSON.stringify(mark))) put('localStorage', HERE, null)
  write(who, read(who))
  return { who, since: mark.since, login }
}

// A page made for this person starts. Did somebody come, or this person sign out, after it was made, it is `old`: closed from the
// start, and its caller loads it anew. Once for each mark, so it can never go round.
export const arrive = (who: string, login?: number): Page => {
  const text = get('localStorage', HERE)
  const mark = markOf(text)
  // Signed out by the mark, but not by the page: it was on its way then, or the mark was not told of a new sign-in.
  const gone = mark?.out && mark.who === who
  const old = mark && login !== undefined && (gone || login < mark.since || login <= (mark.left ?? 0))
  if (old && text !== asked && put('sessionStorage', ASKED, text)) return { who, since: 0, login, old }
  return signedIn(who, login)
}

// Signing out. The mark stays, so that the pages of the same person go on after a new sign-in, and only those.
export const signedOut = (login = 0): void => {
  forgetTyped()
  const mark = markOf(get('localStorage', HERE))
  if (mark) put('localStorage', HERE, JSON.stringify({ ...mark, left: Math.max(mark.since, login), out: true } satisfies Mark))
}

// May this page still take, keep and send what is typed? 'out': not until its person has signed in again. 'closed': never again.
export const hereOn = (page: Page | undefined): Here => {
  const mark = markOf(get('localStorage', HERE))
  if (page?.old) return 'closed'
  if (!page || !mark) return 'mine'
  return mark.who !== page.who || mark.since !== page.since ? 'closed' : mark.out ? 'out' : 'mine'
}

// When to look again. Not only the event of another tab: a page that was frozen may have missed it.
export const onLook = (look: () => void): (() => void) => {
  const events = ['storage', 'focus', 'pageshow', 'visibilitychange', 'input', 'submit']
  for (const event of events) window.addEventListener(event, look, true)
  return () => {
    for (const event of events) window.removeEventListener(event, look, true)
  }
}

export const typedAt = (page: Page | undefined, place: string): Texts => {
  if (!page || hereOn(page) !== 'mine') return {}
  write(page.who, read(page.who))
  const texts = Object(read(page.who)[place]?.texts) as Record<string, unknown>
  return Object.fromEntries(Object.entries(texts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
}

// In place of what was kept there. No texts: nothing is. The same texts keep their age.
export const keepTyped = (page: Page | undefined, place: string, texts: Texts): void => {
  if (!page || hereOn(page) !== 'mine') return
  const places = read(page.who)
  if (JSON.stringify(places[place]?.texts) === JSON.stringify(texts)) return
  if (Object.keys(texts).length) places[place] = { at: Date.now(), texts }
  else delete places[place]
  write(page.who, places)
}

// `newest`: the newest message on the page from this side. The same text: it was sent after all, and only the answer was lost.
export const dropSent = (page: Page | undefined, place: string, newest?: string): void => {
  if (newest !== undefined && typedAt(page, place).body?.trim() === newest) keepTyped(page, place, {})
}
