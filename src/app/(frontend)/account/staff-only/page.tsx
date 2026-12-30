import { redirect } from 'next/navigation'
import { accountId } from '../../../../access'
import { SignOut } from '../_lib/forms'
import { homeOf, isCompany, whoIsHere } from '../_lib/session'
import { text } from '../_lib/text'

const t = text.staffOnly
export const metadata = { title: t.title }

// Where a student or a company person lands who opened /admin (src/accounts/keepOutOfAdmin.ts). Everybody else belongs there.
export default async function StaffOnlyPage() {
  const { user } = await whoIsHere()
  if (!accountId(user)) redirect('/admin')
  return (
    <>
      <h1>{t.title}</h1>
      <p>{isCompany(user) ? t.company : t.student}</p>
      <p>{t.staff}</p>
      <p>
        <a href={homeOf(user)}>{text.accountMenu}</a>
      </p>
      <SignOut />
    </>
  )
}
