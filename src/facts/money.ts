// Fees are typed and shown in euro and stored in whole cents (doc 07 G2). Digits only, never a calculation with fractions.
export const HOW_EURO = 'Type the amount in euro, for example 12500 or 12,500.50.'

// A comma only between thousands and a full stop only before cents, so 12,50 and 12.500 are refused, not guessed.
export const euroToCents = (text: string): number | null => {
  const found = /^(\d+|\d{1,3}(?:,\d{3})+)(?:\.(\d{1,2}))?$/.exec(text.trim())
  if (!found) return null
  const cents = Number(found[1].replaceAll(',', '') + (found[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(cents) ? cents : null
}

export const centsToEuro = (cents: number): string => {
  if (!Number.isSafeInteger(cents) || cents < 0) return String(cents / 100) // only a draft made through the API can hold this
  const digits = String(cents).padStart(3, '0')
  return `${digits.slice(0, -2).replace(/\B(?=(\d{3})+$)/g, ',')}.${digits.slice(-2)}`
}
