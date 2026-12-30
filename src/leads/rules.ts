import { hasRole } from '../access'
import { cleanEmail } from '../accounts/rules'

// Field checks for the public forms (T1-11, T1-12), with no database or framework in them. Each returns a message, or
// null when fine. Stored text may hold any letter but no control character: Postgres refuses a null byte, and a line
// break in a name or an email address is how a header gets injected.

export const PILLARS = ['2', '3', '5'] as const // the notify-me lists (doc 07 4.3)
export type Pillar = (typeof PILLARS)[number]
export const OTHER = 'Other' // D-200

// UTF-16 units, as Payload counts `maxLength`: counting letters here would pass a value that Payload then refuses.
const length = (text: string) => text.length
const oneLine = (value: unknown, max: number): string | null =>
  typeof value !== 'string' || !value.trim() || length(value.trim()) > max || /\p{Cc}/u.test(value) ? `Enter this, at most ${max} characters.` : null

// The same pattern as Payload's own email field (payload 3.96 fields/validations.js): no spaces, quotes, line breaks or
// consecutive dots. Copied because Payload's function needs a whole request just to word its message.
const EMAIL = /^(?!.*\.\.)[\w!#$%&'*+/=?^`{|}~-](?:[\w!#$%&'*+/=?^`{|}~.-]*[\w!#$%&'*+/=?^`{|}~-])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i
export const emailError = (value: unknown): string | null => {
  const email = cleanEmail(value)
  return email.length > 254 || !EMAIL.test(email) ? 'Enter a valid email address.' : null
}

export type QuoteInput = {
  companyName: string
  contactName: string
  email: string
  teamSize: number
  topic: string
  topicOther: string | null
  message: string | null
}
export type Checked<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> }

const MAX_TEAM = 100_000
export const MAX_MESSAGE = 2000 // counted as `length` does, before the ends are trimmed

export const checkQuote = (body: Record<string, unknown>, topics: string[]): Checked<QuoteInput> => {
  const errors: Record<string, string> = {}
  const fail = (field: string, message: string | null) => void (message && (errors[field] = message))
  fail('companyName', oneLine(body.companyName, 200))
  fail('contactName', oneLine(body.contactName, 100))
  fail('email', emailError(body.email))
  const size = typeof body.teamSize === 'string' && /^\d{1,7}$/.test(body.teamSize.trim()) ? Number(body.teamSize) : body.teamSize
  if (!Number.isInteger(size) || (size as number) < 1 || (size as number) > MAX_TEAM) fail('teamSize', `Enter a whole number from 1 to ${MAX_TEAM}.`)
  const topic = typeof body.topic === 'string' ? body.topic : ''
  if (topic !== OTHER && !topics.includes(topic)) fail('topic', 'Choose a topic from the list.')
  const other = topic === OTHER ? oneLine(body.topicOther, 200) : null
  fail('topicOther', other)
  // A browser sends a line break as CR LF; it is one character here, and stored as one.
  const message = typeof body.message === 'string' ? body.message.replace(/\r\n/g, '\n') : body.message
  if (message !== undefined && message !== null && message !== '') {
    // Line breaks and tabs are fine in a message; no other control character is.
    if (typeof message !== 'string' || length(message) > MAX_MESSAGE || /\p{Cc}/u.test(message.replace(/[\n\r\t]/g, ''))) {
      fail('message', 'Use at most 2,000 characters.')
    }
  }
  if (Object.keys(errors).length) return { ok: false, errors }
  return {
    ok: true,
    data: {
      companyName: (body.companyName as string).trim(),
      contactName: (body.contactName as string).trim(),
      email: cleanEmail(body.email),
      teamSize: size as number,
      topic,
      topicOther: topic === OTHER ? (body.topicOther as string).trim() : null,
      message: typeof message === 'string' && message.trim() ? message.trim() : null,
    },
  }
}

export type SignupInput = { email: string; pillar: Pillar; marketingConsent: boolean }

export const checkSignup = (body: Record<string, unknown>): Checked<SignupInput> => {
  const errors: Record<string, string> = {}
  const pillar = (typeof body.pillar === 'string' || typeof body.pillar === 'number' ? String(body.pillar) : '') as Pillar
  if (!PILLARS.includes(pillar)) errors.pillar = 'Choose a list to join.'
  if (emailError(body.email)) errors.email = 'Enter a valid email address.'
  if (body.isAdult !== true) errors.isAdult = 'Please confirm that you are 18 or older.'
  if (body.marketingConsent !== undefined && typeof body.marketingConsent !== 'boolean') errors.marketingConsent = 'Tick or leave empty.'
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, data: { email: cleanEmail(body.email), pillar, marketingConsent: body.marketingConsent === true } }
}

// The token in an email link: 32 random bytes in hex. Anything else cannot be right.
export const TOKEN = /^[0-9a-f]{64}$/

// Who sees the counts screen (T1-21, doc 07 4.10): the roles that may see numbers but not names.
export const COUNT_ROLES = ['admin', 'adviser', 'editor', 'sales'] as const

// With 2-step passed: `_strategy` is 'totp' only then (doc 07 G13). Used by the counts view, which skips Payload's rules.
export const canSeeCounts = (user: unknown): boolean =>
  hasRole(user as never, ...COUNT_ROLES) && (user as { _strategy?: string })._strategy === 'totp'

// The number an Admin gave a privacy request, such as REQ-014. Stored for good, so nothing that holds an address or a name with a
// space gets in; a digit is needed, so a single name does not either.
export const cleanReference = (value: unknown): string => (typeof value === 'string' ? value.trim() : '')
export const referenceError = (value: unknown): string | null =>
  /^(?=.*\d)[A-Za-z0-9/_-]{3,30}$/.test(cleanReference(value)) ? null : 'Enter the reference of this request, such as REQ-014: 3 to 30 letters, digits, - / or _, with at least one digit. Not a name, an email address or a phone number.'

// The privacy tool: Admin only, with 2-step passed.
export const canUsePrivacyTool = (user: unknown): boolean => hasRole(user as never, 'admin') && (user as { _strategy?: string })._strategy === 'totp'
