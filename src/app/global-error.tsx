'use client'
import { ErrorView } from '../site/ErrorView'
import { text } from '../site/text'

// The last resort, used when even the layouts fail (for example the database is down). It is the whole document and
// reads nothing, so it cannot fail the same way. Next shows it in place of Next's own raw error page.
export default function GlobalError({ retry }: { error: Error; retry: () => void }) {
  return (
    <html lang="en">
      <head>
        <title>{`${text.error.title} | ${text.siteName}`}</title>
      </head>
      <body>
        <header>
          <a href="/">{text.siteName}</a>
        </header>
        <main id="main">
          <ErrorView retry={retry} />
        </main>
      </body>
    </html>
  )
}
