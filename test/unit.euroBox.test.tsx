// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cell, everyField, openForm } from './adminForm.helpers'

// Fees and cost figures (F2): euro on the screen, whole cents in what a save sends. Inside Payload's real form.
const BOXES = ['offerings.feeNonEuCents', 'offerings.feeEuCents', 'cost-figures.amountCents']
const BOX = 'offerings.feeEuCents' // may be empty
const OLD = 777700
let form: Awaited<ReturnType<typeof openForm>> | undefined
afterEach(async () => {
  await form?.close()
  form = undefined
})

// Typed over an old amount, so that a box that keeps the old one is found out.
const sentFor = async (typed: string, draft = false) => {
  form = await openForm(BOX, { value: OLD })
  await form.type(typed)
  const sent = await form.save(draft)
  await form.close()
  form = undefined
  return sent
}

it('these three are all the boxes with an amount', async () => {
  expect((await everyField()).filter(({ field }) => field.type === 'number' && /cents/i.test(field.name)).map((f) => f.at)).toEqual(BOXES)
})

describe.each(BOXES)('%s', (at) => {
  it('is labelled in euro and shows euro', async () => {
    form = await openForm(at, { value: 1250050 })
    const label = form.box.querySelector('label')!.textContent!
    expect(label).toMatch(/euro|EUR|€/i)
    expect(label).not.toMatch(/cent/i)
    expect(form.shown()).toMatch(/^12,?500\.50$/)
    await form.put(29)
    expect(form.shown(), 'after a save or a restore put another amount in').toBe('0.29')
    await form.put(null)
    expect(form.shown(), 'no amount is not 0').toBe('')
  })

  it('shows euro in the list', async () => {
    expect(await cell(at, 1250000)).toMatch(/12,500(\.00)?(?!\d)/)
    expect(await cell(at, 1250050)).toContain('12,500.50')
    expect(await cell(at, 29)).toContain('0.29')
    expect(await cell(at, 0)).toMatch(/(^|\D)0(\.00)?($|\D)/)
    for (const empty of [null, undefined]) expect(await cell(at, empty)).not.toMatch(/\d|NaN|null|undefined/)
  })
})

it.each([
  ['12500', 1250000],
  ['12,500', 1250000],
  ['12500.5', 1250050],
  ['12500.50', 1250050],
  ['12,500.50', 1250050],
  ['0', 0],
  ['0.29', 29],
  ['1.15', 115],
  ['19.99', 1999],
  ['4.35', 435],
  ['1234567.89', 123456789],
  ['9,999,999.99', 999999999],
])('%s euro is %i cents', async (typed, amount) => {
  expect(await sentFor(typed)).toBe(amount)
  expect(await sentFor(typed, true), 'as a draft').toBe(amount)
})

// A draft skips the check of the field, and Payload reads a text as far as it is a number: "12,50" is stored as 12 cents. So a
// refused box sends nothing, or something no number can be read from (test/integration.facts.test.ts has what the server does).
const amount = (sent: unknown) => typeof sent === 'number' || (typeof sent === 'string' && sent !== 'nothing sent' && !isNaN(parseFloat(sent)))
it.each(['12.500', '12,50', '1,2500', '1e5', '-1', '12500.555', '0.001', 'abc', '12500 euro only', '12 500 0', '0x10', 'Infinity', 'NaN', '1.2.3', '--'])('%s is refused with words on the page', async (typed) => {
  for (const draft of [false, true]) {
    form = await openForm(BOX, { value: OLD })
    const before = form.words()
    await form.type(typed)
    const sent = await form.save(draft)
    const label = `${typed}, ${draft ? 'draft' : 'publish'}: sent ${JSON.stringify(sent)}`
    expect(amount(sent), label).toBe(false)
    expect(sent, `${label}: the fee is gone and nobody is told`).not.toBeNull()
    expect(form.words(), `${label}: no reason on the page`).not.toBe(before)
    expect(form.words(), `${label}: how to type it`).toMatch(/12,?500/)
    expect(form.shown(), 'what was typed stays').toBe(typed)
    await form.close()
  }
  form = undefined
})

it.each([
  [' 12500 ', 1250000],
  ['€12,500', 1250000],
  ['1,25,000', 12500000],
  ['00012', 1200],
  ['.5', 50],
  ['12.', 1200],
])('%j is %i cents or refused, never another amount', async (typed, right) => {
  for (const draft of [false, true]) {
    const sent = await sentFor(typed, draft)
    if (amount(sent)) expect(sent).toBe(right)
    else expect(sent, 'emptied without a word').not.toBeNull()
  }
})

it('emptying an optional fee empties it, and a wrong amount can be put right', async () => {
  expect(await sentFor('')).toBeNull()
  form = await openForm(BOX, { value: OLD })
  await form.type('12,50')
  await form.save()
  await form.type('1250')
  expect(await form.save()).toBe(125000)
})

it('what the box shows, typed again, is the same amount: 60 amounts up to 9,999,999.99', async () => {
  form = await openForm(BOX, { value: OLD })
  const wrong: unknown[] = []
  for (let n = 0; n < 60; n++) {
    const cents = n < 30 ? [1, 7, 29, 57, 58, 113, 114, 115, 201, 1001, 1999, 7033, 12345, 100001, 999999999][n % 15] + (n > 14 && n % 15 < 14 ? 100 * n : 0) : (n * 104729 * 9973) % 999999999
    await form.put(cents)
    const shown = form.shown()
    await form.type(shown, true)
    if (shown.replaceAll(',', '') !== `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, '0')}` || form.value() !== cents) wrong.push([cents, shown, form.value()])
  }
  expect(wrong).toEqual([])
})
