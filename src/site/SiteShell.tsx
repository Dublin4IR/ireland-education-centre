import type { ReactNode } from 'react'
import { getFooterPages, getSettings } from './data'
import { Shell } from './views'

// The menu and footer around a page. (site)/layout.tsx uses it; a layout outside (site), such as the student pages, can
// wrap its own pages in it too. The page inside supplies the one h1; the shell supplies the one <main>.
export async function SiteShell({ children }: { children: ReactNode }) {
  const [settings, pages] = await Promise.all([getSettings(), getFooterPages()])
  return (
    <Shell settings={settings} footerPages={pages}>
      {children}
    </Shell>
  )
}
