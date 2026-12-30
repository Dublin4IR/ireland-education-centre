import type { ReactNode } from 'react'
import { accountId, isStaff } from '../access'
import { ForStudent } from '../app/(frontend)/account/_lib/Form'
import { SignOut } from '../app/(frontend)/account/_lib/forms'
import { homeOf, login } from '../app/(frontend)/account/_lib/session'
import { loginOf } from '../typed'
import { getFooterPages, getSettings } from './data'
import { text } from './text'
import { Shell } from './views'

// The menu and footer around a page. (site)/layout.tsx uses it; a layout outside (site), such as the student pages, can
// wrap its own pages in it too. The page inside supplies the one h1; the shell supplies the one <main>.
// The settings and the footer come from the cache that everybody shares. Who is signed in is asked for this request alone,
// and nothing of it goes through that cache: it is only handed to the views as they are drawn.
// `site`: a public page.
export async function SiteShell({ children, site }: { children: ReactNode; site?: boolean }) {
  const [settings, pages, { user, came }] = await Promise.all([getSettings(), getFooterPages(), login()])
  const account = accountId(user) ? user : null
  const staff = isStaff(user) && (user as { _strategy?: string })._strategy === 'totp'
  return (
    <>
      {came ? <ForStudent id={account?.id} login={loginOf(account)} site={site} /> : null}
      <Shell
        settings={settings}
        footerPages={pages}
        person={
          account ? (
            <>
              <li>
                <a href={homeOf(account)}>{text.yourAccount}</a>
              </li>
              <li>
                <SignOut />
              </li>
            </>
          ) : staff ? (
            <li>
              <a href="/admin">{text.staffArea}</a>
            </li>
          ) : undefined
        }
      >
        {children}
      </Shell>
    </>
  )
}
