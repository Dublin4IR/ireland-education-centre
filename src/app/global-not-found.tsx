import type { Metadata } from 'next'
import { PORTAL } from '../site/portal'
import { NotFoundView } from '../site/views'
import { text } from '../site/text'

export const metadata: Metadata = { title: `${text.notFound.title} | ${text.siteName}` }

// Next serves this, as plain server-made HTML, for every address that matches no page. It skips the layouts, so it is
// the document itself and needs no database: only the fixed menu below. It leaves out what is stored (the four pillar
// names, the legal pages in the footer and the company line); those would need a database read at build time. (A page that finds no row and calls notFound()
// is drawn by (frontend)/(site)/not-found.tsx; Next 16.4 sends those as an empty page that the browser fills in.)
export default function GlobalNotFound() {
  return (
    <html lang="en">
      <body>
        <a href="#main">{text.skip}</a>
        <header>
          <a href="/">{text.siteName}</a>
          <nav aria-label={text.menuLabel}>
            <ul>
              {(['courses', 'universities', 'scholarships', 'essentials', 'visa', 'guide', 'calculator', 'search'] as const).map((k) => (
                <li key={k}>
                  <a href={`/${k}`}>{text.nav[k]}</a>
                </li>
              ))}
              {PORTAL.open ? (
                <>
                  <li>
                    <a href={PORTAL.book}>{text.bookConsultation}</a>
                  </li>
                  <li>
                    {/* Nothing here knows who is signed in: /account sends each person to the right place. */}
                    <a href="/account">{text.yourAccount}</a>
                  </li>
                </>
              ) : null}
            </ul>
          </nav>
        </header>
        <main id="main">
          <NotFoundView />
        </main>
      </body>
    </html>
  )
}
