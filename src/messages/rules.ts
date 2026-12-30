// The rule on the text of a message, with no database in it: the forms say it before anything is sent.
export const MAX_BODY = 5000 // counted as `length` in the browser does, with the spaces at the ends

// Text only. It is stored as typed and shown as text. Postgres cannot store a NUL character, and no message needs the
// other control characters.
export const messageError = (body: unknown): string | null => {
  if (typeof body !== 'string' || !body.trim()) return 'Write a message first.'
  if (body.length > MAX_BODY) return `A message can have ${MAX_BODY} characters at most.`
  return /[^\P{Cc}\n\r\t]/u.test(body) ? 'The message holds characters that cannot be sent.' : null
}
