import { describe, expect, it } from 'vitest'
import spec from '../openapi.json'
import { text } from '../src/app/(frontend)/account/_lib/text'
import { companyText as company } from '../src/app/(frontend)/account/company/text'

// A9: what people and the API description are told about the limits.

const strings = (value: unknown): string[] => (typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [])
// "5 tries", "five wrong passwords" and the like. The other limits of 5 (booking, quotes) never speak of a password or a lock.
const saysFive = (s: string) => /\b(5|five)\b[\w -]*\b(tries|times|passwords|attempts)\b/i.test(s) && /password|wrong|lock|sign.?in/i.test(s) && !/2-step|code/i.test(s)

describe('A9 the number of tries', () => {
  it('no page text and no line of openapi.json still says 5', () => {
    expect([text, company, spec].flatMap(strings).filter(saysFive)).toEqual([])
  })

  it('the sign-in page and openapi.json say 10 for one device, openapi.json also the lock at 20', () => {
    expect(text.signIn.paused).toContain('10 wrong tries')
    expect(spec.paths['/accounts/login'].post.responses[401].description).toMatch(/\b10 wrong tries.*\b20 wrong tries/)
    expect(spec.paths['/accounts/confirm'].post.description).toMatch(/\b20 tries/)
  })
})

describe('openapi.json lists the new answers', () => {
  const answers = (path: keyof typeof spec.paths) => Object.keys((spec.paths[path] as { post: { responses: object } }).post.responses)
  it.each([
    ['/accounts/login', ['403', '415', '429']],
    ['/accounts/reset-password', ['403', '415']],
  ] as const)('%s: %s', (path, codes) => {
    expect(answers(path)).toEqual(expect.arrayContaining([...codes]))
  })

  it('/accounts/confirm-email-change asks for the password', () => {
    expect(spec.paths['/accounts/confirm-email-change'].post.requestBody.content['application/json'].schema.required.toSorted()).toEqual(['password', 'token'])
  })
})
