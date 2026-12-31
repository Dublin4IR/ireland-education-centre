import type { Payload } from 'payload'
import { expect, it } from 'vitest'
import { KINDS, LATER, newsToken } from '../src/email/kinds'

it('only notices wait for the next day; whoever needs a link, a time or an invite does not (E4)', () => {
  expect([...LATER].sort()).toEqual(['applicationWaits', 'confirmSignup', 'messageForStaff', 'messageForStudent', 'somethingChanged'])
  for (const kind of LATER) expect(KINDS).toHaveProperty(kind)
})
it('the link of a news sign-up is the same each time for the same try, and has the form the pages take', () => {
  const payload = { secret: 'a' } as Payload; const at = new Date('2027-01-01T10:00:00.123Z')
  expect(newsToken(payload, 'a@x.ie', '5', at)).toBe(newsToken(payload, 'a@x.ie', '5', new Date(at))); expect(newsToken(payload, 'a@x.ie', '5', at)).toMatch(/^[0-9a-f]{64}$/)
})
