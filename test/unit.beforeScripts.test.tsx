// @vitest-environment happy-dom
import { act } from 'react'
import { hydrateRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, expect, it, vi } from 'vitest'
import { Time, ZoneNote } from '../src/app/(frontend)/account/_lib/Time'
import { CostCalculator } from '../src/site/CostCalculator'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.restoreAllMocks())

it('the calculator takes no choice until it can count with it (D-03)', async () => {
  const page = document.createElement('div')
  page.innerHTML = renderToString(<CostCalculator figures={[]} />)
  expect(page.querySelector('fieldset')!.disabled).toBe(true)
  // A browser puts back what was chosen on an earlier visit, unseen by React, unless it is told not to.
  for (const box of page.querySelectorAll('select, input')) expect(box.getAttribute('autocomplete')).toBe('off')
  const root = await act(async () => hydrateRoot(page, <CostCalculator figures={[]} />))
  expect(page.querySelector('fieldset')!.disabled).toBe(false)
  await act(async () => root.unmount())
})

it.each([['Etc/Unknown', /16:00 GMT\S* \(Irish time\).*Europe\/Dublin/], ['Asia/Dhaka', /22:00 GMT\+6Times.*Asia\/Dhaka/]])('a device in %s shows times (D-02)', async (zone, shown) => {
  const page = document.createElement('div')
  const it = <><Time at="2027-01-28T16:00:00.000Z" /><ZoneNote /></>
  page.innerHTML = renderToString(it)
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: zone } as never)
  const root = await act(async () => hydrateRoot(page, it))
  expect(page.textContent).toMatch(shown)
  await act(async () => root.unmount())
})
