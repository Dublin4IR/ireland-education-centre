import { describe, expect, it } from 'vitest'
import { checkQuote, checkSignup, cleanReference, emailError, OTHER, referenceError } from '../src/leads/rules'

const GOOD = { companyName: 'Example Ltd', contactName: 'Sam Example', email: 'sam@test.invalid', teamSize: 20, topic: 'Leadership', message: 'Hello' }
const TOPICS = ['Leadership', 'Data']
const bad = (more: object) => {
  const r = checkQuote({ ...GOOD, ...more }, TOPICS)
  return r.ok ? null : r.errors
}

describe('quote form', () => {
  it('accepts a good one, trims it and lowercases the address', () => {
    const r = checkQuote({ ...GOOD, companyName: '  Example Ltd ', email: '  Sam@Test.INVALID ', teamSize: '20', message: '' }, TOPICS)
    expect(r).toEqual({ ok: true, data: { companyName: 'Example Ltd', contactName: 'Sam Example', email: 'sam@test.invalid', teamSize: 20, topic: 'Leadership', topicOther: null, message: null } })
  })

  it('stores hostile text as text: markup, SQL and long unicode are only words', () => {
    const text = `<script>alert(1)</script> '; DROP TABLE quote_requests; -- \${x} {{y}} ${'é'.repeat(10)}`
    const r = checkQuote({ ...GOOD, companyName: text, contactName: text, message: text }, TOPICS)
    expect(r.ok && [r.data.companyName, r.data.contactName, r.data.message]).toEqual([text, text, text])
  })

  it.each(['companyName', 'contactName', 'email', 'teamSize', 'topic'])('refuses %s when it is missing, empty or not text', (field) => {
    for (const value of [undefined, null, '', '   ', 5, true, ['a'], { a: 1 }]) {
      if (field === 'teamSize' && value === 5) continue
      expect(bad({ [field]: value }), `${field} ${JSON.stringify(value)}`).toHaveProperty(field)
    }
  })

  it.each(['companyName', 'contactName', 'topicOther'])('refuses a null byte or line break in the single-line field %s', (field) => {
    for (const value of ['a\u0000b', 'a\nb', 'a\rb', 'a\tb', 'a\u0007b', 'a\u0085b']) {
      expect(bad({ [field]: value, topic: OTHER, topicOther: field === 'topicOther' ? value : 'ok' }), `${field} ${JSON.stringify(value)}`).toHaveProperty(field)
    }
  })

  it('allows line breaks and tabs in the message, but no other control character', () => {
    expect(bad({ message: 'one\ntwo\r\n\tthree' })).toBeNull()
    for (const value of ['a\u0000b', 'a\u0007b', 'a\u001bb', 5, ['x'], { a: 1 }]) expect(bad({ message: value }), JSON.stringify(value)).toHaveProperty('message')
  })

  it('counts characters the way Payload does (UTF-16 units), so a value that passes here is never refused later', () => {
    expect(bad({ companyName: '😀'.repeat(100) })).toBeNull() // 200 units
    expect(bad({ companyName: '😀'.repeat(101) })).toHaveProperty('companyName') // 202 units
    expect(bad({ message: '😀'.repeat(1000) })).toBeNull()
    expect(bad({ message: '😀'.repeat(1001) })).toHaveProperty('message')
    expect(bad({ contactName: 'x'.repeat(101) })).toHaveProperty('contactName')
    expect(bad({ message: 'x'.repeat(2000) })).toBeNull()
    expect(bad({ message: 'x'.repeat(2001) })).toHaveProperty('message')
  })

  it('turns CR LF into LF before it counts and stores, as a browser form post sends them', () => {
    const crlf = 'line\r\n'.repeat(400) // 2,800 characters sent, 2,000 once the CR are gone
    const r = checkQuote({ ...GOOD, message: crlf }, TOPICS)
    expect(r).toMatchObject({ ok: true, data: { message: 'line\n'.repeat(399) + 'line' } })
    expect(bad({ message: 'a\n'.repeat(1000) + 'b' })).toHaveProperty('message') // 2,001
    expect(bad({ message: 'a\r\n'.repeat(1000) })).toBeNull() // 2,000 after
  })

  it('takes a whole team size from 1 to 100,000, as a number or as form text', () => {
    for (const ok of [1, 100000, '1', ' 20 ']) expect(bad({ teamSize: ok }), String(ok)).toBeNull()
    for (const no of [0, -1, 1.5, 100001, '0', '1e3', '1.5', '-3', '٣', '0x10', 'twenty', NaN, Infinity, '99999999999']) {
      expect(bad({ teamSize: no }), String(no)).toHaveProperty('teamSize')
    }
  })

  it('takes the topic from the staff list or "Other" with a text, and nothing else', () => {
    expect(bad({ topic: 'Data' })).toBeNull()
    expect(bad({ topic: 'data' })).toHaveProperty('topic')
    expect(bad({ topic: 'Something staff never listed' })).toHaveProperty('topic')
    expect(bad({ topic: 'other', topicOther: 'x' })).toHaveProperty('topic') // the word is exactly "Other"
    expect(bad({ topic: OTHER })).toHaveProperty('topicOther')
    expect(bad({ topic: OTHER, topicOther: '  ' })).toHaveProperty('topicOther')
    expect(bad({ topic: OTHER, topicOther: 'x'.repeat(201) })).toHaveProperty('topicOther')
    expect(checkQuote({ ...GOOD, topic: OTHER, topicOther: ' Safety ' }, [])).toMatchObject({ ok: true, data: { topic: OTHER, topicOther: 'Safety' } })
    // With an empty list only "Other" works, and a text typed for another topic is dropped.
    expect(checkQuote({ ...GOOD, topic: 'Leadership' }, []).ok).toBe(false)
    expect(checkQuote({ ...GOOD, topicOther: 'ignored' }, TOPICS)).toMatchObject({ ok: true, data: { topicOther: null } })
  })

  it('reports every wrong field at once', () => {
    expect(Object.keys(bad({ companyName: '', email: 'x', teamSize: 0 })!).sort()).toEqual(['companyName', 'email', 'teamSize'])
  })
})

describe('email addresses', () => {
  it('refuse anything that could add a header or a second recipient', () => {
    for (const email of [
      'a@test.invalid\r\nBcc: evil@test.invalid',
      'a@test.invalid\nSubject: hi',
      'a@test.invalid\r\n\r\nbody',
      'a\r\nBcc: evil@test.invalid@test.invalid',
      'a@test.invalid,evil@test.invalid',
      'a@test.invalid;evil@test.invalid',
      'a@test.invalid evil@test.invalid',
      '<a@test.invalid>',
      '"a b"@test.invalid',
      'a@test.invalid\u0000',
      'a@@test.invalid',
      'a@test',
      '@test.invalid',
      `${'a'.repeat(250)}@test.invalid`,
      5,
      ['a@test.invalid'],
      null,
    ]) {
      expect(emailError(email), JSON.stringify(email)).not.toBeNull()
    }
  })

  it('accept a plain address, even with a trailing line break that trimming removes', () => {
    expect(emailError('sam+lead@sub.test.invalid')).toBeNull()
    expect(emailError('sam@test.invalid\r\n')).toBeNull() // the stored value is the trimmed one
  })
})

describe('notify-me form', () => {
  const good = { email: 'Sam@Test.invalid', pillar: '5', isAdult: true }
  it('needs the 18+ tick as a real true, and a list that exists', () => {
    expect(checkSignup(good)).toEqual({ ok: true, data: { email: 'sam@test.invalid', pillar: '5', marketingConsent: false } })
    for (const isAdult of [false, undefined, 'true', 'on', 1, null]) expect(checkSignup({ ...good, isAdult })).toMatchObject({ ok: false, errors: { isAdult: expect.any(String) } })
    for (const pillar of ['1', '4', '6', '', undefined, null, 2.5, ['2'], '2 ']) expect(checkSignup({ ...good, pillar }), String(pillar)).toMatchObject({ ok: false, errors: { pillar: expect.any(String) } })
    for (const pillar of [2, '2', '3', 5]) expect(checkSignup({ ...good, pillar }).ok, String(pillar)).toBe(true)
  })

  it('keeps marketing consent separate, off unless it is a real true', () => {
    expect(checkSignup({ ...good, marketingConsent: true })).toMatchObject({ data: { marketingConsent: true } })
    expect(checkSignup({ ...good, marketingConsent: false })).toMatchObject({ data: { marketingConsent: false } })
    expect(checkSignup({ ...good, marketingConsent: 'yes' }).ok).toBe(false)
  })
})

describe('the reference of a privacy request', () => {
  it.each(['REQ-014', 'r-1', '2026/12_a', `R${'1'.repeat(29)}`, ' REQ-014\n'])('%j is fine', (value) => {
    expect(referenceError(value)).toBeNull()
    expect(cleanReference(value)).toBe(value.trim())
  })
  it.each([undefined, null, 14, ['REQ-014'], '', 'R1', `R${'1'.repeat(30)}`, 'Murphy', 'Sam Murphy 1', 'a1@test.invalid', 'REQ-1\nREQ-2', 'R\u00c9Q-1', 'REQ-\uff11'])('%j is refused, in words that do not repeat it', (value) => {
    expect(referenceError(value)).toContain('Not a name, an email address or a phone number')
  })
})
