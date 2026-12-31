// Where to go after signing in ("return to"), with no framework in it. The address comes from a link anyone can write,
// so only a plain path of a page on this site passes, and everything else becomes the account overview.
export const HOME = '/account'
const BASE = 'http://our.invalid'
const NOT_A_PAGE = /^\/(api|admin|go|account\/sign-in)(\/|$)/ // /go leads to partner sites, and sign-in would lead back to itself

export const safeNext = (value: unknown): string => {
  if (typeof value !== 'string' || !value.startsWith('/') || /[\\\p{Cc}]/u.test(value) || !URL.canParse(value, BASE)) return HOME
  // Checked after parsing: "/..//evil" only then turns into "//evil". No % in the path, so nothing can hide in an encoding.
  const { origin, pathname, search } = new URL(value, BASE)
  return origin === BASE && /^(\/[\w.-]+)*\/?$/.test(pathname) && !NOT_A_PAGE.test(pathname) ? pathname + search : HOME
}

// Where a person goes after signing in: company people have only their own pages, students have none of those. Without
// this a student sent to sign in from a company page would be sent back there, and round again.
export const COMPANY_HOME = '/account/company'
// Where /admin sends somebody who is not staff.
export const STAFF_ONLY = '/account/staff-only'
const isCompanyPage = (path: string) => path === COMPANY_HOME || path.startsWith(`${COMPANY_HOME}/`) || path.startsWith(`${COMPANY_HOME}?`)
export const isStudentPage = (path: string) => path.startsWith(`${HOME}/`) && !isCompanyPage(path)
export const nextFor = (kind: unknown, next: string): string =>
  kind === 'company' ? (isCompanyPage(next) ? next : COMPANY_HOME) : isCompanyPage(next) ? HOME : next

export const signInPath = (next: string): string => `/account/sign-in?next=${encodeURIComponent(next)}`
// With the way back only when there is one.
export const withNext = (path: string, next: string): string => (next === HOME ? path : `${path}${path.includes('?') ? '&' : '?'}next=${encodeURIComponent(next)}`)

// A new person leaves the site to open the email, and its link knows nothing of where they came from. So this browser
// remembers the path from the sign-up until they confirm, for a day at most, and any sign-in or sign-out ends it: the next
// person at a shared device must not be sent there. Checked again when read. In another browser they start at
// the overview, and so they do when the browser keeps nothing.
const KEY = 'iec-next'
const DAY = 24 * 60 * 60 * 1000
export const forget = (): void => {
  try {
    window.localStorage.removeItem(KEY)
  } catch {
    // storage is switched off
  }
}
export const remember = (next: string): void => {
  try {
    if (next === HOME) forget()
    else window.localStorage.setItem(KEY, `${Date.now()} ${next}`)
  } catch {
    // storage is switched off
  }
}
export const recall = (): string => {
  try {
    const [, at, next] = window.localStorage.getItem(KEY)?.match(/^(\d+) (.*)$/) ?? []
    forget()
    const age = Date.now() - Number(at)
    return age >= 0 && age < DAY ? safeNext(next) : HOME
  } catch {
    return HOME
  }
}

// One value of the query. A name given twice counts as not given.
export type Query = Promise<Record<string, string | string[] | undefined>>
export const one = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' && value ? value : undefined)
