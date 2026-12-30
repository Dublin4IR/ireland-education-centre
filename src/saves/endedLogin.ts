import { Forbidden, parseCookies, UnauthorizedError, type PayloadRequest, type SanitizedConfig } from 'payload'

const ENDED = 'Your login has ended. Sign in again in a new tab, then save here again.'

// Only chooses a text, so the cookie is read without proof: it says that this browser had a staff login. A browser drops the
// cookie itself after 2 hours; then the page the request came from says it.
const fromStaff = ({ headers, payload }: PayloadRequest) => {
  try {
    const token = parseCookies(headers).get(`${payload.config.cookiePrefix}-token`)
    if (token) return JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).collection === 'users'
    return /^\/admin(\/|$)/.test(new URL(headers.get('referer') ?? '').pathname)
  } catch {
    return false
  }
}

// On the way out of every refusal, Payload's and our own. The status code stays, and it asks the database nothing. A wrong
// password is another error and keeps its answer.
export const endedLogin: NonNullable<SanitizedConfig['hooks']['afterError']>[number] = ({ error, req }) => {
  if (req.user || !(error instanceof Forbidden || error instanceof UnauthorizedError) || !fromStaff(req)) return
  return { response: { errors: [{ message: ENDED }] } }
}
