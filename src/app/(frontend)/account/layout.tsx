import type { ReactNode } from 'react'
import { accountId } from '../../../access'
import { SiteShell } from '../../../site/SiteShell'
import { loginOf } from '../../../typed'
import { ForStudent } from './_lib/Form'
import { Fresh } from './_lib/Fresh'
import { login } from './_lib/session'
import { text } from './_lib/text'

// Never built ahead of time. The headers (no shared copy, noindex, no-referrer) are in next.config.mjs.
export const dynamic = 'force-dynamic'

// Around every account page, with the menu and footer of the public site. The menu says who is
// signed in (src/site/SiteShell.tsx). That is no check: layouts do not refuse anybody, each page does.
export default async function AccountLayout({ children }: { children: ReactNode }) {
  const who = await login()
  const { user, came } = who
  const account = accountId(user) ? user : null
  const page = await SiteShell({
    who,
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
  return (
    <>
      {came ? <ForStudent id={account?.id} login={loginOf(account)} /> : null}
      {page}
    </>
  )
}
