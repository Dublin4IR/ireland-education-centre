// How a date is shown and typed on the staff screens. Apart from dates.ts, which the browser does not need.
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
export const HOW_DATE = 'Type the date like this: 25 Jun 2027.'
export const DATE_EXAMPLE = 'e.g. 25 Jun 2027'

// The first is the way a date is shown, the others are taken too. Day first, and read strictly: anything else is refused,
// not guessed.
const dateFormat = ['d MMM yyyy', 'dd MMM yyyy', 'd MMMM yyyy', 'dd MMMM yyyy', 'd/M/yyyy', 'dd/MM/yyyy', 'd.M.yyyy', 'dd.MM.yyyy', 'd-M-yyyy', 'dd-MM-yyyy', 'yyyy-MM-dd']
// A date typed in one of these ways, but in small letters or with a space before or after it, which the picker does not take.
// Noon UTC, as the picker stores a day. Null for anything else.
export const readTyped = (text: string): string | null => {
  const tidy = text.trim().toLowerCase()
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(tidy) ?? []
  const [, day = d, sign, month = m, year = y] = /^(\d{1,2})([ ./-])([a-z]{3,}|\d{1,2})\2(\d{4})$/.exec(tidy) ?? []
  const named = MONTHS.findIndex((name) => [name, name.slice(0, 3)].some((one) => one.toLowerCase() === month))
  if (!day || (named < 0) === (sign === ' ')) return null // letters stand between spaces, numbers between the other signs
  const m0 = named < 0 ? Number(month) - 1 : named
  const at = new Date(Date.UTC(Number(year), m0, Number(day), 12))
  return at.getUTCDate() === Number(day) && at.getUTCMonth() === m0 ? at.toISOString() : null
}
export const DATE_FORMAT = { displayFormat: dateFormat[0], overrides: { dateFormat, strictParsing: true } }
