import { dublinToday } from '../accounts/rules'

// The questions of an application (D-195), with no database or framework. `readAnswers` refuses what can never be right,
// so a draft may have gaps; `missing` says what still has to be filled in before it can be sent.

export const ENGLISH = ['taken', 'not_yet'] as const
export const PAYMENT = ['self', 'family', 'loan', 'scholarship', 'employer', 'other'] as const // never bank details

export type Answers = {
  nationality?: string
  qualification?: string
  qualificationGrade?: string
  qualificationYear?: number
  englishTest?: (typeof ENGLISH)[number]
  englishTestName?: string
  englishTestScore?: string
  workExperience?: string
  studyGaps?: string
  payment?: (typeof PAYMENT)[number]
  note?: string
}
type Key = keyof Answers
type Errors = Partial<Record<string, string>>

// Control characters and broken halves of letters: Postgres refuses some of them in JSON, and none is ever typed.
const ODD = /\p{Cs}|[^\P{Cc}\t\n\r]/u

export const text = (max: number) => (value: unknown) =>
  typeof value !== 'string' || ODD.test(value) ? 'Enter plain text.' : value.trim().length > max ? `Use at most ${max} characters.` : null
const choice = (options: readonly string[]) => (value: unknown) => (options.includes(value as string) ? null : `Choose one of: ${options.join(', ')}.`)
const year = (value: unknown) => {
  const last = Number(dublinToday(new Date()).slice(0, 4)) + 1 // a course that ends next year
  return Number.isInteger(value) && (value as number) >= 1950 && (value as number) <= last ? null : `Enter a year from 1950 to ${last}.`
}

// Each question: its name for people (staff screen and PDF) and its check.
export const QUESTIONS: Record<Key, { label: string; check: (value: unknown) => string | null }> = {
  nationality: { label: 'Nationality', check: text(100) },
  qualification: { label: 'Highest qualification', check: text(200) },
  qualificationGrade: { label: 'Grade', check: text(100) },
  qualificationYear: { label: 'Year', check: year },
  englishTest: { label: 'English test', check: choice(ENGLISH) },
  englishTestName: { label: 'Name of the test', check: text(100) },
  englishTestScore: { label: 'Score', check: text(50) },
  workExperience: { label: 'Work experience', check: text(2000) },
  studyGaps: { label: 'Study gaps', check: text(2000) },
  payment: { label: 'How they will pay', check: choice(PAYMENT) },
  note: { label: 'Note', check: text(2000) },
}
const KEYS = Object.keys(QUESTIONS) as Key[]
const TEST_DETAILS: Key[] = ['englishTestName', 'englishTestScore'] // only with a test taken
const empty = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && !value.trim())

// `input` is the whole set so far and replaces the stored one. Empty answers are left out, and so is a score without a test.
export const readAnswers = (input: unknown): { answers: Answers; errors: Errors } => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { answers: {}, errors: { answers: 'Send the answers as an object.' } }
  const errors: Errors = {}
  if (Object.keys(input).some((key) => !Object.hasOwn(QUESTIONS, key))) errors.answers = 'There is an answer to a question that does not exist.'
  const answers: Record<string, unknown> = {}
  for (const key of KEYS) {
    const value = (input as Record<string, unknown>)[key]
    if (empty(value)) continue
    const error = QUESTIONS[key].check(value)
    if (error) errors[key] = error
    else answers[key] = typeof value === 'string' ? value.trim() : value
  }
  if (answers.englishTest !== 'taken') for (const key of TEST_DETAILS) delete answers[key]
  return { answers, errors }
}

export const missing = (answers: Answers): Errors =>
  Object.fromEntries(
    KEYS.filter((key) => key !== 'note' && empty(answers[key]) && (answers.englishTest === 'taken' || !TEST_DETAILS.includes(key))).map((key) => [
      key,
      'Please answer this before you send the application.',
    ]),
  )
