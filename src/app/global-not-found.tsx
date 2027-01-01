import type { Metadata } from 'next'
import { PORTAL } from '../site/portal'
import { Footer, NotFoundView, PillarItems } from '../site/views'
import { text } from '../site/text'

export const metadata: Metadata = { title: `${text.notFound.title} | ${text.siteName}` }

// Made for each request: it was built once before, so its scripts had no nonce and were refused (src/proxy.ts).
export const dynamic = 'force-dynamic'

// What staff typed: the pillar names, the legal pages and the company details, from the cache of the other pages (one
// small query). Nothing may keep this page from standing: an error, or no answer within a second, and it goes without.
// Loaded here and not at the top, so that it also stands when Payload cannot start at all.
const stored = () =>
  Promise.race([
    import('../site/data').then(({ getSettings, getFooterPages }) => Promise.all([getSettings(), getFooterPages()])).catch(() => null),
    new Promise<null>((resolve) => setTimeout(resolve, 1000, null)),
  ])

// Next serves this for every address that matches no page. It skips the layouts, so it is the document itself. (A page
// that finds no row and calls notFound() is drawn by (frontend)/(site)/not-found.tsx; Next 16.4 sends those as an empty
// page that the browser fills in.)
export default async function GlobalNotFound() {
  const found = await stored()
  return (
    <html lang="en">
      <body>
        <a href="#main">{text.skip}</a>
        <header>
          <a href="/">{text.siteName}</a>
          <nav aria-label={text.menuLabel}>
            <ul>
              {found ? <PillarItems pillars={found[0].pillars} /> : null}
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
        {found ? <Footer settings={found[0]} pages={found[1]} /> : null}
      </body>
    </html>
  )
}
