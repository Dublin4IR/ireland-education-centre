// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import GlobalError from '../src/app/global-error'
import { text } from '../src/site/text'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.unstubAllGlobals())

// Row 38: this page must stand whatever happens. It asks for the company details when it stands already.
it.each([
  ['an answer', async () => Response.json({ companyName: 'Test Company', companyNumber: '000000' }), true],
  ['no database', async () => Response.json({ errors: [] }, { status: 500 }), false],
  ['no network', async () => Promise.reject(new TypeError('failed')), false],
  ['an answer that is no data', async () => new Response('<html>'), false],
  ['an empty answer', async () => Response.json(null), false],
] as const)('the last error page with %s', async (_, answer, shown) => {
  const asked: string[] = []
  vi.stubGlobal('fetch', (url: string) => (asked.push(url), answer()))
  const root = createRoot(document as unknown as Element)
  await act(async () => root.render(<GlobalError error={new Error('x')} retry={() => undefined} />))
  await act(async () => new Promise((r) => setTimeout(r, 20)))
  const words = document.body.textContent
  expect(words).toContain(text.error.title)
  expect(words.includes('Test Company. Company number: 000000')).toBe(shown)
  expect(asked).toHaveLength(1)
  expect(asked[0]).toMatch(/^\/api\/globals\/site-settings\?/)
  await act(async () => root.unmount())
})
