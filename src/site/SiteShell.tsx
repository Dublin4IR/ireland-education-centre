import type { ReactNode } from 'react'
import { accountId, isStaff } from '../access'
import { homeOf, login } from '../app/(frontend)/account/_lib/session'
import { loginOf } from '../typed'
import { getFooterPages, getSettings } from './data'
import { ForStudent, SignOut } from './Person'
import { text } from './text'
import { Shell } from './views'

// The menu and footer around a page. (site)/layout.tsx uses it; a layout outside (site), such as the student pages, can
// wrap its own pages in it too. The page inside supplies the one h1; the shell supplies the one <main>.
// The settings and the footer come from the cache that everybody shares. Who is signed in is asked for this request alone,
// and nothing of it goes through that cache: it is only handed to the views as they are drawn.
// `who`: from the account pages, which have asked already and bring their own ForStudent: it has to be there before their forms (account/layout.tsx).
export async function SiteShell({ children, who }: { children: ReactNode; who?: Awaited<ReturnType<typeof login>> }) {
  const [settings, pages, { user, came }] = await Promise.all([getSettings(), getFooterPages(), who ?? login()])
  const account = accountId(user) ? user : null
  const staff = isStaff(user) && (user as { _strategy?: string })._strategy === 'totp'
  return (
    <>
      {came && !who ? <ForStudent id={account?.id} login={loginOf(account)} site /> : null}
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
