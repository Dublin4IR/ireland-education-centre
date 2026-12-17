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

export const signInPath = (next: string): string => `/account/sign-in?next=${encodeURIComponent(next)}`

// One value of the query. A name given twice counts as not given.
export type Query = Promise<Record<string, string | string[] | undefined>>
export const one = (value: string | string[] | undefined): string | undefined => (typeof value === 'string' && value ? value : undefined)
