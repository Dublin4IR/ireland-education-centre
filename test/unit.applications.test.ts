import { expect, it } from 'vitest'
import { missing, readAnswers } from '../src/applications/answers'
import { ANSWERS } from './applications.helpers'

const errors = (input: unknown) => Object.keys(readAnswers(input).errors)
const next = new Date().getFullYear() + 1

it('keeps good answers, trims them and leaves the empty ones out', () => {
  expect(readAnswers({ ...ANSWERS, nationality: ' Example ', note: '  ', studyGaps: null })).toEqual({ answers: { ...ANSWERS, studyGaps: undefined }, errors: {} })
  expect(readAnswers({})).toEqual({ answers: {}, errors: {} })
  expect(readAnswers({ workExperience: 'Two lines\r\n\tand a tab, মোহাম্মদ 😀' }).errors).toEqual({})
})

it('refuses wrong types, odd characters, long text, unknown questions and strange years', () => {
  for (const input of [null, undefined, 'x', 5, [ANSWERS]]) expect(errors(input), JSON.stringify(input)).toEqual(['answers'])
  for (const bad of [5, true, ['x'], { a: 1 }, 'a\u0000b', 'a\u001bb', '\ud800', 'x'.repeat(101)]) expect(errors({ nationality: bad }), JSON.stringify(bad)).toEqual(['nationality'])
  for (const bad of ['2024', 2024.5, 1949, next + 1, NaN, Infinity]) expect(errors({ qualificationYear: bad }), String(bad)).toEqual(['qualificationYear'])
  for (const good of [1950, next]) expect(errors({ qualificationYear: good })).toEqual([])
  expect(errors({ payment: 'IBAN IE00', englishTest: 'yes', note: 'x'.repeat(2001) })).toEqual(['englishTest', 'payment', 'note'])
  expect(errors({ iban: 'x' })).toEqual(['answers'])
  expect(errors(JSON.parse('{"__proto__": {"a": 1}, "constructor": "x"}'))).toEqual(['answers'])
})

it('needs every answer but the note, and a name and score only for a test that was taken', () => {
  expect(missing(ANSWERS as never)).toEqual({})
  for (const key of Object.keys(ANSWERS)) expect(Object.keys(missing({ ...ANSWERS, [key]: undefined } as never)).filter((k) => !k.startsWith('englishTest') || k === key)).toEqual([key])
  const { answers } = readAnswers({ ...ANSWERS, englishTest: 'not_yet' })
  expect(answers).not.toHaveProperty('englishTestScore')
  expect(missing(answers)).toEqual({})
  expect(Object.keys(missing({}))).toHaveLength(8)
})
