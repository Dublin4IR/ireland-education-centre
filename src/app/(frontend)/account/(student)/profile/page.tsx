import { dayInLetters } from '../../../../../accounts/rules'
import { DeleteAccountForm, DownloadForm, EmailForm, PasswordForm, ProfileForm, SignOut } from '../../_lib/forms'
import { student } from '../../_lib/session'
import { text } from '../../_lib/text'

export const metadata = { title: text.profile.title }
const t = text.profile

export default async function ProfilePage() {
  const { user } = await student('/account/profile')
  const waits = user.pendingEmail && user.pendingEmailExpiresAt && new Date(user.pendingEmailExpiresAt) > new Date() ? user.pendingEmail : null
  return (
    <>
      <h1>{t.title}</h1>
      <h2>{t.details}</h2>
      <p>
        {text.fields.dateOfBirth}: <span>{user.dateOfBirth ? dayInLetters(user.dateOfBirth) : text.none}</span>. {t.birthDateWrong} <a href="/account/messages">{t.birthDateWrite}</a>
      </p>
      <ProfileForm
        id={user.id}
        name={user.name}
        phone={user.phone ?? ''}
        country={user.country ?? ''}
        levelWanted={user.levelWanted ?? ''}
        intakeWanted={user.intakeWanted ?? ''}
        marketingConsent={user.marketingConsent}
      />
      <h2>{t.email}</h2>
      <p style={{ overflowWrap: 'anywhere' }}>{t.emailNow(user.email)}</p>
      {waits ? <p style={{ overflowWrap: 'anywhere' }}>{t.emailWaits(waits)}</p> : null}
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
      <p>{t.removeKept}</p>
      <DeleteAccountForm />
    </>
  )
}
