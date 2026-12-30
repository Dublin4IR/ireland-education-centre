import { expect, it } from 'vitest'
import { isListed, missing, readAnswers, sameAnswers, TEST_NAMES, testName, type Answers } from '../src/applications/answers'
import { text } from '../src/app/(frontend)/account/_lib/text'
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

it('F3: nationality in letters, grade and score with a letter or digit, of any alphabet', () => {
  for (const good of ['Bangladeshi', 'বাংলাদেশী', "Côte d'Ivoire"]) expect(errors({ nationality: good }), good).toEqual([])
  for (const bad of ['12345', 'Nepal1', '!!!', '১২৩', '-']) expect(errors({ nationality: bad }), bad).toEqual(['nationality'])
  const score = (englishTestScore: string, englishTestName = 'ETAPP') => errors({ englishTest: 'taken', englishTestName, englishTestScore })
  for (const good of ['First class', 'A+', 'B2', '7.5', '3.4/4', 'প্রথম']) expect([errors({ qualificationGrade: good }), score(good)], good).toEqual([[], []])
  for (const bad of ['!!!', '...', '+', '😀']) expect([errors({ qualificationGrade: bad }), score(bad)], bad).toEqual([['qualificationGrade'], ['englishTestScore']])
})

it('F4: seven tests give a number, the others a level or a pass; no fixed ranges', () => {
  const NUMBER = ['IELTS Academic', 'IELTS UKVI', 'TOEFL iBT® test', 'PTE Academic', 'Duolingo English Test', 'Oxford Test of English', 'LanguageCert Academic']
  expect(TEST_NAMES).toHaveLength(13)
  for (const name of [...TEST_NAMES, 'Linguaskill']) {
    const score = (englishTestScore: string) => errors({ englishTest: 'taken', englishTestName: name, englishTestScore })
    for (const number of ['7.5', '7,5', '110', '999']) expect(score(number), name).toEqual([])
    for (const level of ['B2', 'ISE II', 'Pass', 'hello']) expect(score(level), name).toEqual(NUMBER.includes(name) ? ['englishTestScore'] : [])
  }
  expect([testName(' toefl  IBT '), testName('ielts academic'), testName(' Mine '), isListed('IELTS')]).toEqual(['TOEFL iBT® test', 'IELTS Academic', 'Mine', false])
  expect(sameAnswers({ englishTestName: 'IELTS Academic' }, { englishTestName: 'ielts academic' })).toBe(true)
  expect(sameAnswers({ englishTestName: 'IELTS UKVI' }, { englishTestName: 'ielts academic' })).toBe(false)
})

it('the hint under "Your score" gives no example that the check refuses, whatever the test', () => {
  const examples = text.questionHints.englishTestScore!.match(/\d+(\.\d+)?|\b[ABC][12]\b/g)!
  expect(examples.length).toBeGreaterThan(0)
  for (const englishTestName of [...TEST_NAMES, 'Linguaskill']) {
    for (const englishTestScore of examples) expect(errors({ englishTest: 'taken', englishTestName, englishTestScore }), `${englishTestName}: ${englishTestScore}`).toEqual([])
  }
})

it('F3: what was stored before the rules stays, stops no other answer, and is asked for again at the sending', () => {
  const old = { ...ANSWERS, nationality: '12345', qualificationGrade: '!!!', englishTestName: 'IELTS Academic', englishTestScore: 'hello' } as Answers
  expect(readAnswers({ note: 'New' }, old)).toEqual({ answers: { ...old, note: 'New' }, errors: {} })
  expect(Object.keys(missing(old)).sort()).toEqual(['englishTestScore', 'nationality', 'qualificationGrade'])
  expect(missing({ ...old, nationality: 'Nepali', qualificationGrade: 'A+', englishTestScore: '7' })).toEqual({})
})
