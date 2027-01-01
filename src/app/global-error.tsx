'use client'
import { useEffect, useState } from 'react'
import { CompanyLine, type Company } from '../site/CompanyLine'
import { ErrorView } from '../site/ErrorView'
import { text } from '../site/text'

const COMPANY = `/api/globals/site-settings?depth=0${['companyName', 'legalForm', 'companyNumber', 'registeredOffice'].map((f) => `&select[${f}]=true`).join('')}`

// The last resort, used when even the layouts fail (for example the database is down). It is the whole document and
// needs nothing, so it cannot fail the same way. Next shows it in place of Next's own raw error page.
// Once it stands there, the browser asks for the company details. No answer: the page stays as it is, without them.
export default function GlobalError({ retry }: { error: Error; retry: () => void }) {
  const [company, setCompany] = useState<Company | null>(null)
  useEffect(() => {
    fetch(COMPANY)
      .then((r) => (r.ok ? r.json() : null))
      .then(setCompany)
      .catch(() => undefined)
  }, [])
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
        {company?.companyName ? (
          <footer>
            <CompanyLine {...company} />
          </footer>
        ) : null}
      </body>
    </html>
  )
}
