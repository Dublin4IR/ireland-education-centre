// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { everyField, openForm } from './adminForm.helpers'

// Every date box of the staff screens (F1), typed into as a person does, inside Payload's real form.
const zone = process.env.TZ
let form: Awaited<ReturnType<typeof openForm>> | undefined
afterEach(async () => {
  await form?.close()
  form = undefined
  process.env.TZ = zone ?? ''
  if (zone === undefined) delete process.env.TZ
})
const BOX = 'offerings.applicationDeadline'
const OLD = '2026-01-05T12:00:00.000Z'
const dayOf = (value: unknown) => (typeof value === 'string' && !isNaN(Date.parse(value)) && /^\d{4}-\d\d-\d\dT/.test(value) ? value.slice(0, 10) : null)

// Exactly this day, or refused: nothing the server would take is sent, and the page says how to type a date.
const dayOrRefused = async (typed: string, day: string | null, value: string | null, draft: boolean) => {
  form = await openForm(BOX, { value })
  const before = form.words()
  await form.type(typed)
  const sent = await form.save(draft)
  const label = `${JSON.stringify(typed)} over ${value}, ${draft ? 'draft' : 'publish'}: sent ${JSON.stringify(sent)}`
  if (day && dayOf(sent) === day) return
  expect(dayOf(sent), label).toBeNull()
  expect(sent, `${label}: the date is gone and nobody is told`).not.toBeNull()
  expect(form.words(), `${label}: no reason on the page`).not.toBe(before)
  expect(form.words(), label).toContain('25 Jun 2027')
}

it('every date box shows the month in letters, and an empty one shows how to type a date', async () => {
  const boxes = (await everyField()).filter(({ at, field, admin }) => field.type === 'date' && admin.hidden !== true && !field.hidden && !at.startsWith('payload-'))
  for (const must of ['partners.logoPermissionOn', 'partners.archivedAt', 'partners.checkedOn', 'courses.archivedAt', BOX, 'scholarships.deadline', 'pages.lastUpdated', 'users.deactivatedAt', 'quote-requests.actedOn', 'companies.emptySince'])
    expect(boxes.map((b) => b.at)).toContain(must)
  const wrong: string[] = []
  for (const { at } of boxes) {
    form = await openForm(at, { value: '2027-06-25T12:00:00.000Z' })
    if (!form.shown().startsWith('25 Jun 2027')) wrong.push(`${at} shows ${form.shown()}`)
    await form.close()
    form = await openForm(at)
    if (!/\b\d{1,2} [A-Z][a-z]{2} \d{4}\b/.test(form.input().placeholder)) wrong.push(`${at} when empty shows ${JSON.stringify(form.input().placeholder)}`)
    await form.close()
  }
  form = undefined
  expect(wrong).toEqual([])
})

describe.each(['Asia/Dhaka', 'Europe/Dublin', 'America/New_York'])('in %s', (tz) => {
  it('a date typed as it is shown is that day', async () => {
    process.env.TZ = tz
    expect(new Date('2027-06-25T12:00:00Z').getHours(), 'the clock of this test').toBe({ 'Asia/Dhaka': 18, 'Europe/Dublin': 13, 'America/New_York': 8 }[tz])
    for (const [typed, day] of [['25 Jun 2027', '2027-06-25'], ['1 Jan 2028', '2028-01-01'], ['31 Dec 2027', '2027-12-31']]) {
      form = await openForm(BOX, { value: OLD })
      await form.type(typed)
      expect(dayOf(await form.save()), typed).toBe(day)
      await form.close()
    }
    form = undefined
  })

  it.each([
    ['25/06/2027', '2027-06-25'],
    ['07/06/2027', '2027-06-07'],
    ['2027-06-25', '2027-06-25'],
    ['25.06.2027', '2027-06-25'],
  ])('%s is %s or refused, never another day', async (typed, day) => {
    process.env.TZ = tz
    for (const value of [OLD, null])
      for (const draft of [false, true]) {
        await dayOrRefused(typed, day, value, draft)
        await form!.close()
      }
    form = undefined
  })
})

it.each([
  ['7/6/2027', '2027-06-07'],
  ['07/06/27', '2027-06-07'],
  ['25 June 2027', '2027-06-25'],
  ['25-06-2027', '2027-06-25'],
  ['06/25/2027', null], // the American way: there is no month 25
  ['31/02/2027', null],
  ['31 Feb 2027', null],
  ['25 Jun', null],
  ['25', null],
  ['tomorrow', null],
])('%s is %s or refused with words, never another day', async (typed, day) => {
  for (const draft of [false, true]) {
    await dayOrRefused(typed, day, OLD, draft)
    await form!.close()
  }
  form = undefined
})

// Round 7a, B21: refused before, with words that showed the same date.
it.each(['25 jun 2027', '25 JUNE 2027', ' 25 Jun 2027', '25 Jun 2027 ', '25/06/2027 '])('%j is that day, typed or pasted, as a draft or published', async (typed) => {
  for (const paste of [false, true])
    for (const draft of [false, true]) {
      form = await openForm(BOX, { value: OLD })
      await form.type(typed, paste)
      expect(await form.save(draft)).toBe('2027-06-25T12:00:00.000Z')
      await form.close()
    }
  form = undefined
})

it('a pasted date counts as a typed one', async () => {
  form = await openForm(BOX, { value: OLD })
  await form.type('25 Jun 2027', true)
  expect(dayOf(await form.save())).toBe('2027-06-25')
})

it('emptying the box empties the date, and a box nobody touched keeps its value to the second', async () => {
  form = await openForm(BOX, { value: OLD })
  await form.type('')
  expect(await form.save()).toBeNull()
  await form.close()
  form = await openForm('consultation-slots.startsAt', { value: '2027-06-25T15:30:00.000Z' })
  expect(await form.save()).toBe('2027-06-25T15:30:00.000Z')
})

it.each(['Asia/Dhaka', 'Europe/Dublin', 'America/New_York'])('a day picked with the mouse is that day in %s', async (tz) => {
  process.env.TZ = tz
  form = await openForm(BOX, { value: '2027-06-10T12:00:00.000Z' })
  const mouse = (el: Element) =>
    act(async () => {
      for (const kind of ['mousedown', 'mouseup', 'click']) el.dispatchEvent(new MouseEvent(kind, { bubbles: true, cancelable: true }))
    })
  await mouse(form.input())
  const day = document.querySelector('.react-datepicker__day--025:not(.react-datepicker__day--outside-month)')
  expect(day, 'the calendar is open').not.toBeNull()
  await mouse(day!)
  expect(dayOf(await form.save())).toBe('2027-06-25')
})
