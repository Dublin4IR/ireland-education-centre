import { APIError } from 'payload'
import { expect, it, vi } from 'vitest'
import { logger } from '../src/logger'

// S2 of fix round 6: a refusal (an answer of 400 to 499) can name a company. The name does not go into the log.
type Line = { err: Error & { status?: number } }
const cleaned = (err: unknown) => {
  const method = vi.fn()
  logger.options.hooks.logMethod.call({} as never, [{ err }] as never, method as never, 30)
  return (method.mock.calls[0][0] as Line).err
}
const HOSTILE = 'Zebra "the"\nfinch $& $1 Ltd'

it('leaves out everything from the first quotation mark to the last, in the message and in the stack', () => {
  const said = `We may have this company already: "${HOSTILE}", "Quokka". Link the quote to it.`
  const refused = new APIError(said, 409)
  const line = cleaned(refused)
  expect(line.message).toBe('We may have this company already: "...". Link the quote to it.')
  expect(line.stack).toContain(line.message)
  expect(line.stack).toMatch(/\n\s+at /)
  expect(line.stack).not.toMatch(/Zebra|finch|Quokka/)
  expect(line).toBeInstanceOf(APIError)
  expect(line.status).toBe(409)
  // The answer is made from the same object: it keeps its words.
  expect(refused.message).toBe(said)
  expect(refused.stack).toContain('Zebra')
})

it.each([400, 499])('does so for a %i', (status) => expect(cleaned(new APIError('Take "Zebra" out.', status)).message).toBe('Take "..." out.'))

it.each([399, 500])('leaves a %i as it is', (status) => {
  const error = new APIError('Take "Zebra" out.', status)
  expect(cleaned(error)).toBe(error)
  expect(error.message).toBe('Take "Zebra" out.')
})

it.each(['A 5" screen is refused.', 'Not found.', ''])('leaves one mark or none readable: %j', (message) => expect(cleaned(new APIError(message, 404)).message).toBe(message))

it('is quick on a very long name', () => {
  const started = performance.now()
  expect(cleaned(new APIError(`Take "${'"x\n'.repeat(1_000_000)}" out.`, 409)).message).toBe('Take "..." out.')
  expect(cleaned(new APIError(`"${'x'.repeat(3_000_000)}`, 409)).message).toHaveLength(3_000_001)
  expect(performance.now() - started).toBeLessThan(500)
})
