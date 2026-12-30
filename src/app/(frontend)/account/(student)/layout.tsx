import type { ReactNode } from 'react'
import { text } from '../_lib/text'

const MENU = [
  ['/account', text.home.title],
  ['/account/applications', text.applications.title],
  ['/account/documents', text.documents.title],
  ['/account/consultations', text.consultations.title],
  ['/account/messages', text.messages.title],
  ['/account/saved', text.saved.title],
  ['/account/profile', text.profile.title],
]

// Plain links, not next/link: each page is loaded anew, so none stays in the browser's memory after signing out.
export default function StudentLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <nav aria-label={text.accountMenu}>
        <ul>
          {MENU.map(([href, label]) => (
            <li key={href}>
              <a href={href}>{label}</a>
            </li>
          ))}
        </ul>
      </nav>
      {children}
    </>
  )
}
