import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => ({ useRouter: () => ({}), useSearchParams: () => new URLSearchParams() }))

// On a phone the button that was pressed can be far below the answer, so the answer stays at the top of the window, and the window keeps
// room there for the button that the keyboard goes back to. Seen in a browser on 1 January 2027; this only notices when one of the two goes.
it('the answer line of the company people page stays in view, and covers no button with the keyboard on it', async () => {
  const { Told } = await import('../src/app/(frontend)/account/company/forms')
  expect(renderToStaticMarkup(<Told>x</Told>)).toMatch(/<p role="status" style="position:sticky;top:0;[^"]*background:/)
  const { default: RootLayout } = await import('../src/app/(frontend)/layout')
  expect(renderToStaticMarkup(<RootLayout>x</RootLayout>)).toMatch(/<html lang="en" style="scroll-padding-top:[1-9]/)
})
