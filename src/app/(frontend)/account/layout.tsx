import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { Fresh } from './_lib/Fresh'
import { text } from './_lib/text'

export const metadata: Metadata = { title: { default: text.siteName, template: `%s | ${text.siteName}` } }
// Never built ahead of time. The headers (no shared copy, noindex, no-referrer) are in next.config.mjs.
export const dynamic = 'force-dynamic'

// Around every account page. Nothing personal here: layouts do not check who is asking, each page does.
export default function AccountLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <a href="#main">{text.skip}</a>
      <header>
        <a href="/">{text.siteName}</a>
      </header>
      <main id="main">
        <noscript>
          <p>{text.needsScript}</p>
        </noscript>
        {children}
      </main>
      <Fresh />
    </>
  )
}
