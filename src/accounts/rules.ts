// Sign-up rules with no database or framework in them (T1-24). Each returns a message, or null when fine.

export const dublinToday = (now: Date): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)

const isRealDay = (day: string): boolean => {
  const d = new Date(`${day}T00:00:00.000Z`)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) && !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day
}

// Days compare as text (YYYY-MM-DD). Born on 29 February: 18 from 1 March, since the 18th year is never a leap year.
export const birthDateError = (day: unknown, now = new Date()): string | null => {
  if (typeof day !== 'string' || !isRealDay(day) || day < '1900-01-01') return 'Enter a real date of birth, as YYYY-MM-DD.'
  const eighteenth = `${Number(day.slice(0, 4)) + 18}${day.slice(4)}`
  return eighteenth <= dublinToday(now) ? null : 'You must be 18 or older to have an account.'
}

export const passwordError = (password: unknown): string | null => {
  if (typeof password !== 'string' || [...password].length < 12 || password.trim() === '') return 'Use at least 12 characters.'
  return password.length > 200 ? 'Use at most 200 characters.' : null
}

export const nameError = (name: unknown): string | null =>
  typeof name !== 'string' || !name.trim() || name.length > 100 || /\p{Cc}/u.test(name) ? 'Enter your name (at most 100 characters).' : null

// Payload lowercases and trims only on save; every lookup needs the same form.
export const cleanEmail = (email: unknown): string => (typeof email === 'string' ? email.trim().toLowerCase() : '')
