import { dublinToday } from '../accounts/rules'

// The questions of an application (D-195), with no database or framework. `readAnswers` refuses what can never be right,
// so a draft may have gaps; `missing` says what still has to be filled in before it can be sent.

export const ENGLISH = ['taken', 'not_yet'] as const
export const PAYMENT = ['self', 'family', 'loan', 'scholarship', 'employer', 'other'] as const // never bank details

// The English tests the Irish visa office takes (its page "English language requirements for study visas", copied 30 Dec 2026).
// The name itself is stored. Any other text is "Another test". `number`: its result is a number, not a level or a pass.
const TESTS: { name: string; number?: true }[] = [
  { name: 'IELTS Academic', number: true },
  { name: 'IELTS UKVI', number: true },
  { name: 'TOEFL iBT® test', number: true }, // as ETS asks, with its line (ETS_LINE)
  { name: 'PTE Academic', number: true },
  { name: 'Duolingo English Test', number: true },
  { name: 'Cambridge English' },
  { name: 'Oxford Test of English', number: true },
  { name: 'LanguageCert Academic', number: true },
  { name: 'LanguageCert International ESOL' },
  { name: 'Trinity ISE' },
  { name: 'Skills for English' },
  { name: 'ETAPP' },
  { name: 'IELCA' },
]
export const ETS_LINE = 'TOEFL iBT® is a registered trademark of ETS. This product is not endorsed or approved by ETS.'
export const TEST_NAMES = TESTS.map((t) => t.name)
export const OTHER_TEST = 'other' // the choice on the form; never stored
// "toefl ibt" typed before there was a list is the TOEFL iBT® test.
const plain = (name: string) => name.toLowerCase().replace(/[®™]/g, '').replace(/\s+/g, ' ').trim().replace(/ test$/, '')
const listed = (name: string) => TESTS.find((t) => plain(t.name) === plain(name))
// How a stored name is shown. `isListed`: whether it is one of the list.
export const testName = (name: string): string => listed(name)?.name ?? name.trim()
export const isListed = (name: string): boolean => Boolean(listed(name))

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
export const LONG = 2000 // characters in each of the three big boxes, without the spaces at the ends
export const TEST_OR_NOT = 'You gave the name or score of a test. Choose "Yes", or empty those two fields.'
type Key = keyof Answers
type Errors = Partial<Record<string, string>>

// Control characters and broken halves of letters: Postgres refuses some of them in JSON, and none is ever typed.
const ODD = /\p{Cs}|[^\P{Cc}\t\n\r]/u

export const text = (max: number) => (value: unknown) =>
  typeof value !== 'string' || ODD.test(value) ? 'Enter plain text.' : value.trim().length > max ? `Use at most ${max} characters.` : null
const nationality = (value: unknown) => text(100)(value) ?? (/\p{N}/u.test(value as string) || !/\p{L}/u.test(value as string) ? 'Write your nationality in letters, without digits.' : null)
const result = (max: number) => (value: unknown) => text(max)(value) ?? (/[\p{L}\p{N}]/u.test(value as string) ? null : 'Use at least one letter or digit.')
const choice = (options: readonly string[]) => (value: unknown) => (options.includes(value as string) ? null : `Choose one of: ${options.join(', ')}.`)
const year = (value: unknown) => {
  const last = Number(dublinToday(new Date()).slice(0, 4)) + 1 // a course that ends next year
  return Number.isInteger(value) && (value as number) >= 1950 && (value as number) <= last ? null : `Enter a year from 1950 to ${last}.`
}

// Each question: its name for people (staff screen and PDF) and its check.
export const QUESTIONS: Record<Key, { label: string; check: (value: unknown) => string | null }> = {
  nationality: { label: 'Nationality', check: nationality },
  qualification: { label: 'Highest qualification', check: text(200) },
  qualificationGrade: { label: 'Grade', check: result(100) },
  qualificationYear: { label: 'Year', check: year },
  englishTest: { label: 'English test', check: choice(ENGLISH) },
  englishTestName: { label: 'Name of the test', check: text(100) },
  englishTestScore: { label: 'Score', check: result(50) },
  workExperience: { label: 'Work experience', check: text(LONG) },
  studyGaps: { label: 'Study gaps', check: text(LONG) },
  payment: { label: 'How they will pay', check: choice(PAYMENT) },
  note: { label: 'Note', check: text(LONG) },
}
const KEYS = Object.keys(QUESTIONS) as Key[]
const TEST_DETAILS: Key[] = ['englishTestName', 'englishTestScore'] // only with a test taken
const scoreError = ({ englishTestName: name, englishTestScore: score }: Answers) =>
  name && score && listed(name)?.number && !/^\d+([.,]\d+)?$/.test(score) ? `The result of ${testName(name)} is a number. Write only the number, for example 7.5 or 110.` : null
const empty = (value: unknown) => value === undefined || value === null || (typeof value === 'string' && !value.trim())

// `stored` with the answers of `input` in it: an empty one is cleared, one that is not named stays. The rule on the test is
// for the result. Its name or score goes when `input` says there is no test, and is refused when only `stored` says so (another
// tab did): the person has just typed it and must hear that it is not kept.
export const readAnswers = (input: unknown, stored: Answers = {}): { answers: Answers; errors: Errors } => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { answers: {}, errors: { answers: 'Send the answers as an object.' } }
  const errors: Errors = {}
  if (Object.keys(input).some((key) => !Object.hasOwn(QUESTIONS, key))) errors.answers = 'There is an answer to a question that does not exist.'
  const answers: Record<string, unknown> = { ...stored }
  for (const key of KEYS.filter((key) => Object.hasOwn(input, key))) {
    const value = (input as Record<string, unknown>)[key]
    delete answers[key]
    if (empty(value)) continue
    const error = QUESTIONS[key].check(value)
    if (error) errors[key] = error
    else answers[key] = typeof value === 'string' ? value.trim() : value
  }
  if (answers.englishTest !== 'taken') {
    if (!Object.hasOwn(input, 'englishTest') && TEST_DETAILS.some((key) => !empty((input as Answers)[key]))) errors.englishTest = TEST_OR_NOT
    for (const key of TEST_DETAILS) delete answers[key]
  }
  // Only when one of the two is given: an older pair stops nobody from saving another box.
  const wrong = TEST_DETAILS.some((key) => !empty((input as Answers)[key])) && !errors.englishTestScore && scoreError(answers)
  if (wrong) errors.englishTestScore = wrong
  return { answers, errors }
}

// Whether a page showed exactly the stored answers. A box shows every line break as \n.
const shown = (value: unknown) => (empty(value) ? null : typeof value === 'string' ? value.trim().replace(/\r\n?/g, '\n') : value)
export const sameAnswers = (page: unknown, stored: Answers): boolean => KEYS.every((key) => {
  const [a, b] = [shown((Object(page) as Answers)[key]), shown(stored[key])]
  return a === b || (key === 'englishTestName' && typeof a === 'string' && typeof b === 'string' && testName(a) === testName(b)) // the list shows its own spelling
})

// Also what was stored before a rule was there and would be refused now.
export const missing = (answers: Answers): Errors => {
  const errors: Errors = {}
  for (const key of KEYS.filter((key) => answers.englishTest === 'taken' || !TEST_DETAILS.includes(key))) {
    const wrong = !empty(answers[key]) ? QUESTIONS[key].check(answers[key]) : key === 'note' ? null : 'Please answer this before you send the application.'
    if (wrong) errors[key] = wrong
  }
  const score = answers.englishTest === 'taken' && !errors.englishTestScore && scoreError(answers)
  return score ? { ...errors, englishTestScore: score } : errors
}
