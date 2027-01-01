import config from '@payload-config'
import { describe, expect, it } from 'vitest'
import { Campuses, CostFigures, Courses, Essentials, GuidePages, Offerings, Pages, Partners, Scholarships, ShortLinks, VisaSteps } from '../src/collections/facts'
import { DATE_FORMAT, MONTHS, readTyped } from '../src/facts/dateFormat'
import { tooMuch } from '../src/facts/shallowQueries'
import { readable } from '../src/facts/words'

describe('B21 a date as people type it', () => {
  it('small or capital letters, and a space before or after', () => {
    for (const text of ['25 jun 2027', '25 JUN 2027', ' 25 Jun 2027', '25 june 2027 ', '25/06/2027 ', ' 25.6.2027', '25-06-2027 ', ' 2027-06-25 ']) expect(readTyped(text), text).toBe('2027-06-25T12:00:00.000Z')
    for (const [i, month] of MONTHS.entries()) expect(readTyped(`1 ${month.slice(0, 3).toLowerCase()} 2028`), month).toBe(new Date(Date.UTC(2028, i, 1, 12)).toISOString())
  })
  it('anything else is not guessed', () => {
    for (const text of ['', 'x', '25', '25 jun 27', '31 jun 2027', '30 feb 2027', '0 jan 2027', '25 ju 2027', '25 juni 2027', '6/25/2027', '25/06-2027', '25 06 2027', '25/jun/2027', '2027-6-25', '2027-02-30', '25 jun 2027 x', '25  jun 2027', `${' '.repeat(50_000)}x`]) expect(readTyped(text), text.slice(0, 20)).toBeNull()
    expect(DATE_FORMAT.overrides.dateFormat).toHaveLength(11) // a way more there needs a look at readTyped
  })
})

it('a page number that no list has, or a made-up row, is refused', () => {
  for (const page of ['1', '2', '100000', '1e3']) expect(tooMuch({ page }), page).toBeNull()
  for (const page of ['-1', '0', '1.5', '9e-7', 'Infinity', '-Infinity', '1e99', '100001', '', 'x', ['1', '2'], { a: '1' }]) {
    expect(tooMuch({ page }), String(page)).toMatch(/`page`/)
  }
  for (const page of ['-1', '1.5', 'Infinity', '1e99']) expect(tooMuch({ joins: { rows: { page } } }), `join ${page}`).toMatch(/`page`/)
  for (const data of ['{"id":"x"}', '{}', { id: 'x' }, '']) expect(tooMuch({ data }), JSON.stringify(data)).toMatch(/`data`/)
  expect(tooMuch({ data: '{' })).not.toBeNull()
})

it('B27 raw words are plain on a screen', () => {
  expect(['sent_to_iec', 'partner_course', 'on_list', 'sim', 'money_transfer', 'similar', '1', 'EUR'].map(readable)).toEqual(['Sent to IEC', 'Partner course', 'On list', 'SIM', 'Money transfer', 'Similar', '1', 'EUR'])
  expect([Offerings.labels?.singular, Offerings.labels?.plural]).toEqual(['Intake', 'Intakes'])
})

it('C6 every content list shows whether a row is on the site, and B14 "Duplicate" stands only where a copy can be saved', () => {
  const all = [Partners, Campuses, Courses, Offerings, Scholarships, CostFigures, Essentials, GuidePages, VisaSteps, Pages]
  for (const c of all) expect(c.admin?.defaultColumns, c.slug).toContain('_status')
  for (const c of [...all, ShortLinks]) expect(Boolean(c.disableDuplicate), c.slug).toBe([Campuses, Courses, Offerings, VisaSteps, ShortLinks].includes(c))
})

it('row 24: only a guide page says where the link of another source goes', () => {
  const source = (c: { fields: unknown[] }) => (c.fields as { name?: string; admin?: { description?: string } }[]).find((f) => f.name === 'sourceUrl')?.admin?.description
  expect(source(GuidePages)).toBe('One source for this section. A fact from another website? Put its link in the text, right beside it.')
  for (const c of [Partners, Campuses, Courses, Offerings, Scholarships, CostFigures, Essentials, VisaSteps]) expect(source(c), c.slug).toBeUndefined()
})

// Two lines at the end of src/payload.config.ts: without them nothing breaks, the screens only say less.
it('the page of a version names who saved it, the list starts with the last saved one, and no choice list shows a raw word', async () => {
  const { collections, globals } = await config
  const named = collections.filter((c) => c.flattenedFields.some((f) => f.name === 'changedBy'))
  expect(named).toHaveLength(9)
  for (const { admin, slug } of named) expect(admin.components?.views?.edit, slug).toMatchObject({ version: { Component: '/components/SavedBy#SavedBy' }, versions: { Component: '/components/SavedBy#NewestFirst' } })
  const options = [...collections, ...globals].flatMap((c) => c.flattenedFields.flatMap((f) => (f.type === 'select' ? f.options : [])))
  expect(options.length).toBeGreaterThan(50)
  expect(options.filter((o) => typeof o === 'string')).toEqual([])
})
