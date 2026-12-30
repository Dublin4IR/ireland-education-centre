import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CostCalculator } from '../src/site/CostCalculator'
import type { CostRow } from '../src/site/data'
import { text } from '../src/app/(frontend)/account/_lib/text'
import { newTab, refusal, translate } from './typedText.helpers'

// F1: a browser that translates the page puts every text into elements of its own. What changes afterwards must still show.
// The page that is read again: integration.documentsPage.test.tsx.
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined }) }))

let tab: ReturnType<typeof newTab>
beforeEach(() => void (tab = newTab()))
afterEach(() => tab.close())

describe.each(['wrap', 'replace'] as const)('F1: a translated page (%s)', (how) => {
  it('the character count follows the typing', async () => {
    await tab.load((m) => <m.MessageForm max={5000} />)
    translate(tab.document, how)
    await tab.type({ body: 'x'.repeat(1234) })
    expect(tab.text()).toContain('1,234')
    await tab.type({ body: 'x'.repeat(5001) })
    expect(tab.text()).toContain('5,001')
  })

  it('a refusal, a second one, and what worked in the end are all said', async () => {
    await tab.load((m) => <m.MessageForm max={5000} />)
    translate(tab.document, how)
    await tab.type({ body: 'hello' })
    tab.answer(() => refusal(409, 'The first reason.'))
    await tab.press('Send')
    expect(tab.text()).toContain('The first reason.')
    translate(tab.document, how)
    tab.answer(() => refusal(409, 'The second reason.'))
    await tab.press('Send')
    expect(tab.text()).toContain('The second reason.')
    expect(tab.text()).not.toContain('The first reason.')
    translate(tab.document, how)
    tab.answer(() => Response.json({}))
    await tab.press('Send')
    expect(tab.text()).toContain(text.messages.sent)
    expect(tab.text()).not.toContain('The second reason.')
    expect(tab.errors).toEqual([])
  })

  it('the total and the sources of the calculator follow the boxes', async () => {
    const row = (area: string, category: string, amountCents: number, more: Partial<CostRow> = {}) =>
      ({ id: `${area}-${category}`, area, category, amountCents, period: 'month', sourceUrl: `https://${area.replaceAll('_', '-')}.test.invalid/x`, checkedOn: '2026-12-01', ...more }) as CostRow
    const figures = [row('dublin', 'food', 30000), row('rest_of_ireland', 'food', 12300, { checkedOn: null })]
    const Page = (): ReactNode => <CostCalculator figures={figures} />
    await tab.load(() => <><Page /><button type="button">x</button></>)
    const [area] = [...tab.document.querySelectorAll('select')]
    translate(tab.document, how)
    tab.enter(area, 'rest_of_ireland')
    await vi.waitFor(() => expect(tab.$('[aria-live]').textContent).toMatch(/123\.00.*1,476\.00/))
    expect(tab.$('tbody').textContent).toMatch(/rest-of-ireland\.test\.invalid/)
    translate(tab.document, how)
    tab.enter(area, 'dublin')
    await vi.waitFor(() => expect(tab.$('[aria-live]').textContent).toMatch(/300\.00.*3,600\.00/))
    expect(tab.$('tbody').textContent).toMatch(/dublin\.test\.invalid/)
    expect(tab.errors).toEqual([])
  })
})
