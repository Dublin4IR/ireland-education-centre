import type { ReactNode } from 'react'
import { SiteShell } from '../../../site/SiteShell'
import { Fresh } from './_lib/Fresh'
import { text } from './_lib/text'

// Never built ahead of time. The headers (no shared copy, noindex, no-referrer) are in next.config.mjs.
export const dynamic = 'force-dynamic'

// Around every account page, with the menu and footer of the public site. The menu says who is
// signed in (src/site/SiteShell.tsx). That is no check: layouts do not refuse anybody, each page does.
export default async function AccountLayout({ children }: { children: ReactNode }) {
  return SiteShell({
    children: (
      <>
        <noscript>
          <p>{text.needsScript}</p>
        </noscript>
        {children}
        <Fresh />
      </>
    ),
  })
}
