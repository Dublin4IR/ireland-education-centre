import type { Payload } from 'payload'
import { FILES } from '../src/load/sheet'

// Fake sheets for the data loader. Every name starts with `tag`, so purge() removes exactly what a test loaded.
export const tag = () => `zq${Math.random().toString(36).slice(2, 8)}`
export const csv = (...rows: string[][]) => rows.map((r) => r.map((c) => (/[",\n\r]/.test(c) ? `"${c.replaceAll('"', '""')}"` : c)).join(',')).join('\n') + '\n'

export const HEAD = {
  partners: ['partner name', 'website', 'logo file name', 'source URL', 'checked on'],
  campuses: ['partner name', 'campus name', 'city', 'county', 'address', 'source URL', 'checked on'],
  courses: [
    'partner name', 'course title', 'level', 'subject', 'duration', 'mode', 'official course URL',
    'visa list status', 'list name', 'source URL', 'checked on',
  ],
  offerings: [
    'partner name', 'course title', 'campus name', 'intake month', 'intake year', 'fee non-EU (EUR)',
    'fee EU (EUR)', 'application deadline', 'source URL', 'checked on',
  ],
}
const SRC = 'https://src.test.invalid/x'
const DAY = '2026-12-01'
export const partnerRow = (name: string) => [name, 'https://p.test.invalid', '', SRC, DAY]
export const campusRow = (p: string, campus = 'Main') => [p, campus, 'Dublin', 'Dublin', '1 Test Street', SRC, DAY]
export const courseRow = (p: string, title: string) => [p, title, "Master's", 'Data', '1 year', 'full-time', 'https://p.test.invalid/c', 'on list', 'Fake list', SRC, DAY]
export const offeringRow = (p: string, course: string, campus = 'Main', month = '9') => [p, course, campus, month, '2027', '12500', '', '2027-06-30', SRC, DAY]

type Rows = Partial<Record<keyof typeof HEAD, string[][]>>
export const files = (rows: Rows): Record<(typeof FILES)[number], string> =>
  Object.fromEntries(
    (Object.keys(HEAD) as (keyof typeof HEAD)[]).map((k) => [`${k}.csv`, csv(HEAD[k], ...(rows[k] ?? []))]),
  ) as never

// One partner with `courses` courses, one campus and one offering per course.
export const simple = (p: string, courses = 1): Rows => ({
  partners: [partnerRow(p)],
  campuses: [campusRow(p)],
  courses: Array.from({ length: courses }, (_, i) => courseRow(p, `Course ${i}`)),
  offerings: Array.from({ length: courses }, (_, i) => offeringRow(p, `Course ${i}`)),
})
export const join = (...r: Rows[]): Rows =>
  Object.fromEntries((Object.keys(HEAD) as (keyof typeof HEAD)[]).map((k) => [k, r.flatMap((x) => x[k] ?? [])]))

const P = `(SELECT id FROM partners WHERE slug LIKE $1)`
const WHERE: Record<string, string> = {
  partners: `slug LIKE $1`,
  campuses: `partner_id IN ${P}`,
  courses: `partner_id IN ${P}`,
  offerings: `course_id IN (SELECT id FROM courses WHERE partner_id IN ${P})`,
}
export const count = async (payload: Payload, table: string, prefix: string) =>
  Number((await payload.db.pool.query(`SELECT count(*) FROM ${table} WHERE ${WHERE[table]}`, [`${prefix}%`])).rows[0].count)

// Loaded rows are committed for real (that is the point), so tests remove them by hand: courses and offerings
// are never deletable through Payload.
export const purge = async (payload: Payload, ...prefixes: string[]) => {
  const q = (s: string) => payload.db.pool.query(s, [prefixes.map((p) => `${p}%`)])
  const P = `(SELECT id FROM partners WHERE slug LIKE ANY($1))`
  const C = `(SELECT id FROM courses WHERE partner_id IN ${P})`
  const K = `(SELECT id FROM campuses WHERE partner_id IN ${P})`
  await q(`DELETE FROM _offerings_v WHERE parent_id IN (SELECT id FROM offerings WHERE course_id IN ${C})`)
  await q(`DELETE FROM offerings WHERE course_id IN ${C}`)
  await q(`DELETE FROM _short_links_v WHERE version_course_id IN ${C}`)
  await q(`DELETE FROM short_links WHERE course_id IN ${C}`) // publishing a course makes one
  await q(`DELETE FROM _courses_v WHERE parent_id IN ${C}`)
  await q(`DELETE FROM courses WHERE partner_id IN ${P}`)
  await q(`DELETE FROM _campuses_v WHERE parent_id IN ${K}`)
  await q(`DELETE FROM campuses WHERE partner_id IN ${P}`)
  await q(`DELETE FROM _partners_v WHERE parent_id IN ${P}`)
  await q(`DELETE FROM partners WHERE slug LIKE ANY($1)`)
}
