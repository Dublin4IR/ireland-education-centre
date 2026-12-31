import config from '@payload-config'
import { expect, it } from 'vitest'
import { emails } from '../src/accounts/emails'

it('the staff email says what was changed, in a fixed order, and what to do', () => {
  const { subject, html } = emails.staffChanged('Sam & Co', 'code email password')
  expect(subject).toBe('Your staff login was changed')
  expect(html).toContain('Hello Sam &#38; Co,')
  expect(html).toContain('An Admin changed this on your staff login: your email address, your password, your 2-step login.')
  expect(html).toContain('tell another Admin')
})

it('the page after "Forgot password" promises an email only to a staff member', async () => {
  const { i18n } = await config
  const { authentication } = (i18n.translations as { en: { authentication: Record<string, string> } }).en
  expect(authentication).toEqual({
    emailSent: 'Check your email',
    checkYourEmailForPasswordReset: 'If this address belongs to a staff member, an email is on its way. No email? Ask an Admin for a new password.',
  })
})
