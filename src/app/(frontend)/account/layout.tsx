import type { ReactNode } from 'react'
import { SiteShell } from '../../../site/SiteShell'
import { Fresh } from './_lib/Fresh'
import { text } from './_lib/text'

// Never built ahead of time. The headers (no shared copy, noindex, no-referrer) are in next.config.mjs.
export const dynamic = 'force-dynamic'

// Around every account page, with the menu and footer of the public site. Those come from the shared cache, so they are
// the same for everybody. Nothing personal here: layouts do not check who is asking, each page does.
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
