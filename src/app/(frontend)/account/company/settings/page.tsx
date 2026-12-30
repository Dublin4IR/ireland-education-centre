import { loginOf } from '../../../../../typed'
import { ForStudent } from '../../_lib/Form'
import { DeleteAccountForm, DownloadForm, PasswordForm, SignOut } from '../../_lib/forms'
import { companyPerson } from '../../_lib/session'
import { companyText } from '../text'

export const metadata = { title: companyText.settings.title }
const t = companyText.settings

// A company person's own account (GDPR): change the password, download the data, delete the account. The forms are the
// student pages' own; the endpoints take any signed-in account and refuse staff.
export default async function CompanySettings() {
  const { user } = await companyPerson('/account/company/settings')
  return (
    <>
      <ForStudent id={user.id} login={loginOf(user)} />
      <h1>{t.title}</h1>
      <p>
        <a href="/account/company">{t.back}</a>
      </p>
      <p style={{ overflowWrap: 'anywhere' }}>{t.email(user.email)}</p>
      <p>{t.noPassword}</p>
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
      <DeleteAccountForm ask={t.removeAsk} />
    </>
  )
}
