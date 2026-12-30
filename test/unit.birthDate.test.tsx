// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { birthDateError } from '../src/accounts/rules'
import { mergeWrite, type Row } from '../src/db/staleWrites'
import { boxes, describedBy, groupOf, MONTHS, put, putDate, putDay } from './birthDate.helpers'

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }))
const { SignUpForm } = await import('../src/app/(frontend)/account/_lib/forms')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The real sign-up form in a fake browser (B1). The fake server asks the real rule about the date, keeps what it was sent,
// and refuses the email when a test says so.
let sent: { dateOfBirth?: unknown }[]
let accepted: unknown[]
let badEmail: boolean
let box: HTMLElement
let root: Root
const refusal = (path: string, message: string) => Response.json({ errors: [{ message: 'x', data: { errors: [{ path, message }] } }] }, { status: 400 })
const draw = async () => {
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await act(async () => root.render(<SignUpForm next="/account" />))
}
const wipe = async () => {
  await act(async () => root.unmount())
  box.remove()
}
beforeEach(async () => {
  sent = []
  accepted = []
  badEmail = false
  vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
    const body = JSON.parse(init.body)
    sent.push(body)
    const wrong = birthDateError(body.dateOfBirth)
    if (wrong) return refusal('dateOfBirth', wrong)
    if (badEmail) return refusal('email', 'Enter a valid email address.')
    accepted.push(body.dateOfBirth)
    return Response.json({ message: 'ok' })
  })
  await draw()
})
const zone = process.env.TZ
afterEach(async () => {
  await wipe()
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const field = (name: string) => box.querySelector<HTMLInputElement>(`[name=${name}]`)!
const rest = () => {
  put(field('name'), 'Test Student')
  put(field('email'), 'a@test.invalid')
  put(field('password'), 'not-a-real-password-1')
  if (!field('privacyNotice').checked) field('privacyNotice').click()
}
const press = () => act(async () => [...box.querySelectorAll('button')].find((b) => /create account/i.test(b.textContent!))!.click())
const send = async (fill: () => void) => {
  await act(async () => {
    rest()
    fill()
  })
  await press()
}
const atTheBoxes = () => {
  const { day, month, year } = boxes(box)
  return [groupOf(day).group, day, month, year].map(describedBy).join(' ')
}

describe('three boxes at sign-up (B1)', () => {
  it('day, month by name and year, under one name, with no date box of the browser', () => {
    const { day, month, year } = boxes(box)
    expect(box.querySelector('input[type=date]')).toBeNull()
    expect('options' in month && [...month.options].map((o) => o.textContent!.trim()).filter((o) => MONTHS.includes(o))).toEqual(MONTHS)
    const { group, name } = groupOf(day)
    expect(name).toMatch(/date of birth/i)
    for (const other of [month, year]) expect(groupOf(other).group).toBe(group)
    const order = [...box.querySelectorAll('input, select')]
    expect([day, month, year].map((el) => order.indexOf(el) - order.indexOf(day)), 'the order of the Tab key').toEqual([0, 1, 2])
    for (const el of [day, month, year]) expect([el.tabIndex, el.disabled]).toEqual([0, false])
    // The browser may fill them in, as it could the one box before (WCAG 1.3.5).
    expect([day, month, year].map((el) => el.getAttribute('autocomplete'))).toEqual(['bday-day', 'bday-month', 'bday-year'])
  })

  it.each([
    ['en-US', 'America/Los_Angeles'],
    ['en-GB', 'Europe/London'],
    ['bn-BD', 'Asia/Dhaka'],
    ['ar', 'Pacific/Kiritimati'],
  ])('a browser set to %s, in %s, sends the day the student meant', async (language, place) => {
    process.env.TZ = place
    expect(new Intl.DateTimeFormat().resolvedOptions().timeZone, 'the zone is really set').toBe(place)
    vi.stubGlobal('navigator', { language, languages: [language] })
    // Code that names no language gets the one of the browser.
    const Real = Intl.DateTimeFormat
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (l?: string, o?: object) {
      return new Real(l ?? language, o)
    } as never)
    const local = Date.prototype.toLocaleDateString
    vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (this: Date, l?: Intl.LocalesArgument, o?: object) {
      return local.call(this, l ?? language, o)
    })
    const days = ['2000-04-03', '2000-03-04', '1999-12-31', '2000-01-01', '2000-02-29', '1900-01-01']
    for (const day of days) {
      await wipe()
      await draw()
      await send(() => putDay(box, day))
    }
    expect(accepted).toEqual(days)
  })

  it('a day with a zero in front is the same day', async () => {
    await send(() => putDate(box, { day: '03', month: 4, year: '2000' }))
    expect(accepted).toEqual(['2000-04-03'])
  })

  it.each([
    ['31 February', '31', 2, '2000'],
    ['30 February in a leap year', '30', 2, '2000'],
    ['29 February in another year', '29', 2, '2001'],
    ['31 April', '31', 4, '2000'],
  ])('%s is refused with words at the boxes, everything stays, and it can be put right', async (_, day, month, year) => {
    await send(() => putDate(box, { day, month, year }))
    expect(accepted).toEqual([])
    expect(atTheBoxes()).toMatch(/real|exist|valid/i)
    expect(box.textContent).not.toMatch(/YYYY|MM-DD/i)
    const now = boxes(box)
    expect([now.day.value, now.year.value, 'options' in now.month && now.month.selectedOptions[0].textContent!.trim()]).toEqual([day, year, MONTHS[month - 1]])
    expect(field('name').value).toBe('Test Student')
    expect([now.day, now.month, now.year], 'the focus is where the mistake is').toContain(document.activeElement)
    expect([now.day, now.month, now.year].some((el) => el.getAttribute('aria-invalid') === 'true')).toBe(true)
    await send(() => put(boxes(box).day, '28'))
    expect(accepted).toEqual([`${year}-${String(month).padStart(2, '0')}-28`])
  })

  it('the three boxes keep their values when another box is wrong', async () => {
    badEmail = true
    await send(() => putDay(box, '2000-04-03'))
    expect(box.textContent).toContain('Enter a valid email address.')
    const { day, month, year } = boxes(box)
    expect([day.value, 'options' in month && month.selectedOptions[0].textContent!.trim(), year.value]).toEqual(['3', 'April', '2000'])
    expect([day, month, year].some((el) => el.getAttribute('aria-invalid') === 'true')).toBe(false)
    badEmail = false
    await send(() => undefined)
    expect(accepted).toEqual(['2000-04-03'])
  })

  it('under 18 is refused as today, at the boxes', async () => {
    await send(() => putDay(box, `${new Date().getFullYear() - 10}-01-31`))
    expect(accepted).toEqual([])
    expect(atTheBoxes()).toContain('You must be 18 or older to have an account.')
  })

  // The browser may stop it at the box, the form may, or the server: it never becomes some other day.
  it.each([
    ...['ab', '0', '32', '-3', '3.5', '1e1', '003x', ''].map((day) => [day, 4, '2000'] as const),
    ...['0', '99', '0099', '1899', '122000', '20 00', 'abcd', '2e3', '-2000', '2000.5', ''].map((year) => ['3', 4, year] as const),
    ['3', '', '2000'] as const,
    ['', '', ''] as const,
  ])('day "%s", month "%s", year "%s" is not accepted, and nobody is told a computer format', async (day, month, year) => {
    await send(() => putDate(box, { day, month, year }))
    expect(accepted).toEqual([])
    expect(box.textContent).not.toMatch(/YYYY|MM-DD/i)
  })

  it.each([['৩', '২০০০'], ['٣', '٢٠٠٠'], [' 3 ', ' 2000 ']])('digits as "%s" and "%s" are read right or refused, never as another day', async (day, year) => {
    await send(() => putDate(box, { day, month: 4, year }))
    for (const got of accepted) expect(got).toBe('2000-04-03')
    if (!accepted.length) expect(box.textContent).not.toMatch(/YYYY|MM-DD/i)
  })
})

describe('the rule itself', () => {
  it('years far out and other spellings of a date are no date', () => {
    for (const bad of ['0000-01-01', '0001-01-01', '1899-12-31', '122000-01-01', '+122000-01-01', '-000001-01-01', '２０００-01-01', '2000-04-03\n', ' 2000-04-03', '2000-04-31', '2100-02-29']) {
      expect(birthDateError(bad), JSON.stringify(bad)).not.toBeNull()
    }
    expect(birthDateError('1900-01-01')).toBeNull()
  })
})

it('a write that began before the correction does not carry the old date (B6)', () => {
  const row = (more: Row = {}): Row => ({ id: '1', name: 'A', phone: null, dateOfBirth: '2000-04-03T00:00:00.000Z', hash: 'h', email: 'a@test.invalid', sessions: [], ...more })
  const now = row({ dateOfBirth: '2000-03-04T00:00:00.000Z' })
  expect(mergeWrite(row(), row({ phone: '1' }), now)).toMatchObject({ columns: { phone: '1' }, lateEdit: false })
  expect(mergeWrite(row(), row({ sessions: [{ id: 's', expiresAt: '2030' }] }), now)).toMatchObject({ columns: {}, lateSignIn: false })
})
