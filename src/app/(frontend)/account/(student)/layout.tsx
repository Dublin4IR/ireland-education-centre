import type { ReactNode } from 'react'
import { loginOf } from '../../../../typed'
import { ForStudent } from '../_lib/Form'
import { isStudent, whoIsHere } from '../_lib/session'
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
// The student's id is only for `call` to send back, so the server can refuse a page made for somebody else, and with the time
// of the login for src/typed.ts.
export default async function StudentLayout({ children }: { children: ReactNode }) {
  const { user } = await whoIsHere()
  return (
    <>
      <ForStudent id={isStudent(user) ? user.id : undefined} login={loginOf(user)} />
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
