import * as qs from 'node:querystring'
import { describe, expect, it } from 'vitest'
import { tooMuch } from '../src/facts/shallowQueries'

// How a query is counted (B1 of fix round 1). As it reaches the server is in security.publicQueries.test.ts.
const and = (n: number) => ({ and: Array.from({ length: n }, () => ({ title: { equals: 'x' } })) })

describe('conditions', () => {
  it('`and` and `or` do not count, one field with two operators counts twice', () => {
    expect(tooMuch({ where: { or: [and(10), { AND: and(10).and }] } })).toBeNull()
    expect(tooMuch({ where: { or: [and(20), { title: {} }] } })).toBeNull()
    expect(tooMuch({ where: { ...and(19), title: { exists: 'true', like: 'x' } } })).toMatch(/20 filters/)
  })

  it('those of every join and those inside `contains` count too', () => {
    expect(tooMuch({ where: and(10), joins: { a: { where: and(5) }, b: { where: and(5) }, c: 'false' } })).toBeNull()
    expect(tooMuch({ where: and(10), joins: { a: { where: and(5) }, b: { where: and(6) } } })).toMatch(/20 filters/)
    for (const value of [and(20), [and(20)], { 0: and(20) }]) expect(tooMuch({ where: { history: { contains: value } } })).toMatch(/20 filters/)
  })

  it('a list too long for the parser comes as an object, and is refused as well', () => {
    expect(tooMuch({ where: { id: { in: Object.fromEntries(Array.from({ length: 1100 }, (_, i) => [i, `v${i}`])) } } })).not.toBeNull()
  })
})

describe('values', () => {
  it('text with commas is a list for `in`, `not_in` and `all`, and one value for the rest', () => {
    const text = Array(100).fill('abc').join(',')
    for (const op of ['in', 'not_in', 'all']) {
      expect(tooMuch({ where: { id: { [op]: text } } }), op).toBeNull()
      expect(tooMuch({ where: { id: { [op]: `${text},d` } } }), op).toMatch(/100 values/)
      expect(tooMuch({ where: { id: { [op]: `a,${'b'.repeat(201)}` } } }), op).toMatch(/200 characters/)
    }
    expect(tooMuch({ where: { id: { equals: text } } })).toMatch(/200 characters/)
  })
})

it('`limit`, `depth` and `pagination`, as text', () => {
  for (const q of ['', 'limit=1', 'limit=100', 'pagination=false&limit=100', 'pagination=true', 'depth=0', 'depth=2']) expect(tooMuch(qs.parse(q)), q).toBeNull()
  for (const q of ['limit=0', 'limit=101', 'limit=-1', 'limit=', 'limit=x', 'limit=1.5', 'limit=0x65', 'pagination=false', 'depth=3', 'depth=3x', 'depth=', 'limit=1&limit=2']) expect(tooMuch(qs.parse(q)), q).not.toBeNull()
})

it('what cannot be read is refused, not an error', () => {
  for (const raw of [{ where: '{"and":[' }, { where: { a: { equals: { toString: 1 } } } }, { joins: { a: null } }]) expect(tooMuch(raw)).toBe('The query cannot be read.')
})
