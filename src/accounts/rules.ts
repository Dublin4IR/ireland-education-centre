// Sign-up rules with no database or framework in them (T1-24). Each returns a message, or null when fine.

// The one refusal that says so: the page and the login are of two people (refuseOtherPage). The page closes on these words alone.
export const OTHER_PAGE = 'This page was made for somebody else. Reload it.'

export const dublinToday = (now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

export const isRealDay = (day: unknown): day is string => {
  if (typeof day !== 'string') return false
  const d = new Date(`${day}T00:00:00.000Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day
}

const TOO_YOUNG = 'You must be 18 or older to have an account.'
// Days compare as text (YYYY-MM-DD). Born on 29 February: 18 from 1 March, since the 18th year is never a leap year.
export const birthDateError = (day: unknown, now = new Date()): string | null => {
  if (!isRealDay(day) || day < '1900-01-01') return 'Enter a real date of birth, such as 3 April 2000.'
  const eighteenth = `${Number(day.slice(0, 4)) + 18}${day.slice(4)}`
  return eighteenth <= dublinToday(now) ? null : TOO_YOUNG
}

// For an Admin who corrects the date. `was`: the date it has now.
export const correctionError = (day: unknown, was: string): string | null => {
  const wrong = birthDateError(day)
  if (wrong === TOO_YOUNG) return 'With this date the student is not yet 18, and IEC cannot keep the account. Nothing was changed. Ask the owner, then use the privacy screen.'
  return wrong ?? (day === was ? 'This is the date we have already.' : null)
}

// "3 April 2000". A date of birth is kept as midnight UTC, so any other zone could show the day before.
export const dayInLetters = (day: string): string =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(day))

export const passwordError = (password: unknown): string | null => {
  if (typeof password !== 'string' || [...password].length < 12 || password.trim() === '') return 'Use at least 12 characters.'
  return password.length > 200 ? 'Use at most 200 characters.' : null
}

export const nameError = (name: unknown): string | null =>
  typeof name !== 'string' || !name.trim() || name.length > 100 || /\p{Cc}/u.test(name) ? 'Enter your name (at most 100 characters).' : null

// 15 digits at most: ITU-T E.164, which counts the country code and not a leading 00. 7 is our own lower end.
export const phoneError = (phone: unknown): string | null => {
  if (phone === null || phone === undefined || phone === '') return null
  const digits = typeof phone === 'string' && phone.length <= 40 && /^[\d\s+().-]+$/.test(phone) ? phone.replace(/\D/g, '').replace(/^00/, '').length : 0
  return digits >= 7 && digits <= 15 ? null : 'Enter a phone number of 7 to 15 digits, such as +353 1 234 5678. Use only digits, spaces and + ( ) - .'
}

// Payload lowercases and trims only on save; every lookup needs the same form.
export const cleanEmail = (email: unknown): string => (typeof email === 'string' ? email.trim().toLowerCase() : '')
