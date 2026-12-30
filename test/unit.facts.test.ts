import { afterEach, describe, expect, it, vi } from 'vitest'
import { isDate } from '../src/facts/dates'
import { httpsUrl, notInFuture, reviewDueFrom, slugText, wholeCents, wholeNumber } from '../src/facts/fields'

const ok = (validate: unknown, value: unknown, required = true) =>
  (validate as (v: unknown, o: unknown) => unknown)(value, { required }) === true

afterEach(() => vi.useRealTimers())

describe('review due date', () => {
  it.each([
    ['2026-12-01T12:00:00.000Z', 6, '2027-06-01T12:00:00.000Z'],
    ['2026-08-31T12:00:00.000Z', 6, '2027-02-28T12:00:00.000Z'],
    ['2027-08-31T12:00:00.000Z', 6, '2028-02-29T12:00:00.000Z'],
    ['2027-01-31T12:00:00.000Z', 1, '2027-02-28T12:00:00.000Z'],
    ['2026-11-30T12:00:00.000Z', 3, '2027-02-28T12:00:00.000Z'],
  ])('%s plus %i months is %s', (from, months, due) => expect(reviewDueFrom(from, months)).toBe(due))
  it('is empty when a draft has nothing usable', () => {
    for (const [d, m] of [[null, 6], ['2026-12-01', null], ['nonsense', 6], ['2026-12-01', 1e12]]) expect(reviewDueFrom(d, m)).toBeNull()
  })
})

it('a checked date may be today in Dublin, never later', () => {
  vi.useFakeTimers({ now: new Date('2026-07-14T23:30:00Z') }) // already 15 July in Dublin
  expect(ok(notInFuture, '2026-07-15T12:00:00.000Z')).toBe(true)
  expect(ok(notInFuture, '2026-07-16T12:00:00.000Z')).toBe(false)
  for (const bad of [null, undefined, '', 'nonsense']) expect(ok(notInFuture, bad)).toBe(false)
})

it('a date is a text or a moment that can be read as one, and nothing else', () => {
  for (const good of ['2027-06-25T12:00:00.000Z', '2027-06-25', new Date()]) expect(isDate(good), String(good)).toBe(true)
  for (const bad of ['', 'x', { typed: 'x' }, { typed: '25 Jun 2027' }, new Date('x'), null, undefined, true, 1, ['2027-06-25']]) expect(isDate(bad), JSON.stringify(bad)).toBe(false)
})

it('links must be https', () => {
  expect(ok(httpsUrl, 'https://example.ie/a?b=c#d')).toBe(true)
  expect(ok(httpsUrl, '', false)).toBe(true)
  for (const bad of ['', null, 'http://a.ie', 'javascript:alert(1)', ' https://a.ie', 'https://', 'https://a.ie\nx', 'https:\\\\a.ie', '//a.ie'])
    expect(ok(httpsUrl, bad), String(bad)).toBe(false)
})

it('money is whole cents', () => {
  for (const good of [0, 1, 1250000]) expect(ok(wholeCents, good)).toBe(true)
  expect(ok(wholeCents, null, false)).toBe(true)
  for (const bad of [null, -1, 12.5, NaN, Infinity, '100']) expect(ok(wholeCents, bad), String(bad)).toBe(false)
})

it('slugs and whole numbers', () => {
  for (const good of ['a', 'msc-data-2']) expect(ok(slugText, good)).toBe(true)
  for (const bad of ['', null, 'A', 'a--b', '-a', 'a/b', '../a', 'a b']) expect(ok(slugText, bad), String(bad)).toBe(false)
  expect(ok(wholeNumber(1, 12), 12)).toBe(true)
  for (const bad of [0, 13, 1.5, null]) expect(ok(wholeNumber(1, 12), bad), String(bad)).toBe(false)
})
