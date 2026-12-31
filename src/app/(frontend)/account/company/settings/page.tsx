import { membershipsOf, membersOf } from '../../../../../companies/data'
import { DeleteAccountForm, DownloadForm, EmailForm, PasswordForm, SignOut } from '../../_lib/forms'
import { companyPerson } from '../../_lib/session'
import { text } from '../../_lib/text'
import { companyText } from '../text'

export const metadata = { title: companyText.settings.title }
const t = companyText.settings

// A company person's own account (GDPR): change the password, download the data, delete the account. The forms are the
// student pages' own; the endpoints take any signed-in account and refuse staff.
export default async function CompanySettings() {
  const { payload, user } = await companyPerson('/account/company/settings')
  const db = payload.db.drizzle
  // The companies that are without an admin once this account is gone. Still allowed (doc 07 7.1), but said first.
  const alone: string[] = []
  for (const c of await membershipsOf(db, user.id)) {
    if (c.role === 'company_admin' && !(await membersOf(db, c.company, user.id)).some((p) => p.joined && p.role === 'company_admin' && !p.you)) alone.push(c.name)
  }
  const waits = user.pendingEmail && user.pendingEmailExpiresAt && new Date(user.pendingEmailExpiresAt) > new Date() ? user.pendingEmail : null
  return (
    <>
      <h1>{t.title}</h1>
      <p>
        <a href="/account/company">{t.back}</a>
      </p>
      <p style={{ overflowWrap: 'anywhere' }}>{t.email(user.email)}</p>
      <h2>{text.profile.email}</h2>
      {waits ? <p style={{ overflowWrap: 'anywhere' }}>{text.profile.emailWaits(waits)}</p> : null}
      <EmailForm />
      <h2>{t.password}</h2>
      <PasswordForm />
      <h2>{t.sessions}</h2>
      <SignOut />
      <SignOut everywhere />
      <h2>{t.download}</h2>
      <p>{t.downloadIntro}</p>
      <DownloadForm />
      <h2>{t.remove}</h2>
      <p>{t.removeIntro}</p>
      <DeleteAccountForm ask={t.removeAsk(alone)} />
    </>
  )
}
