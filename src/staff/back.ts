// Where a person goes after a right 2-step code: the page inside /admin they asked for, query included. What comes in is from an
// address that anyone can write, so only the plain letters of our own paths pass: no dots, no percent signs, no second slash.
const HOME = '/admin'
const INSIDE = /^\/admin(\/[\w-]+)*\/?([?#][^]*)?$/
const SIGN_IN_OR_OUT = ['logout', 'logout-inactivity', 'login', 'forgot', 'reset', 'verify-totp', 'setup-totp']

export const safeBack = (value: unknown): string =>
  typeof value === 'string' && INSIDE.test(value) && !SIGN_IN_OR_OUT.includes(value.split(/[/?#]/, 3)[2]?.toLowerCase()) ? value : HOME

// The add-on forgets the page asked for: right after the password it says "back to /admin/login". That request still names the
// sign-in page it came from, with Payload's `redirect` in it. So nothing has to be kept anywhere.
export const askedAtLogin = (referer: string | null): string => {
  const from = referer && URL.canParse(referer) ? new URL(referer) : null
  return from?.pathname === '/admin/login' ? safeBack(from.searchParams.get('redirect')) : HOME
}
