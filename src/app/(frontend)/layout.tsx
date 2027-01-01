import type { Metadata } from 'next'
import type React from 'react'
import { text } from '../../site/text'

export const metadata: Metadata = { title: { default: text.siteName, template: `%s | ${text.siteName}` } }
// Pages are made per request from cached data (site/versioned.ts), so the build needs no database and a change shows at once.
export const dynamic = 'force-dynamic'

// Only the document. The menu and footer are in (site)/layout.tsx, so that not-found and error pages, which Next draws
// inside the nearest layout below this one, come out as whole pages with the menu and footer.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    // Lines that stay at the top (role="status", the warning above a form) must not hide the button that the keyboard goes back to.
    <html lang="en" style={{ scrollPaddingTop: '6rem' }}>
      <body>{children}</body>
    </html>
  )
}
