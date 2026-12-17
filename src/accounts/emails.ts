import { siteUrl } from '../siteUrl'

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// Pages the designer builds later. Each reads `token` from its address and posts it to the matching endpoint on a
// button press, never on load: mail scanners open links.
const link = (path: string, token?: string): string => {
  const url = `${siteUrl}/account/${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`
  return `<a href="${url}">${url}</a>`
}

const page = (greeting: string, ...paragraphs: string[]): string =>
  [greeting, ...paragraphs, 'Ireland Education Centre'].map((p) => `<p>${p}</p>`).join('\n')

// The name is whatever the person typed, so it goes only to addresses they have proved are theirs.
// Otherwise sign-up would send a stranger's text to anyone.
const hello = (name: string): string => `Hello ${escapeHtml(name)},`

export const emails = {
  confirm: (token: string) => ({
    subject: 'Confirm your email address',
    html: page(
      'Hello,',
      `To finish creating your account, confirm this email address: ${link('confirm', token)}`,
      'If you did not sign up, ignore this email and do not use the link.',
    ),
  }),
  alreadyRegistered: (name: string | null) => ({
    subject: 'You already have an account',
    html: page(
      name ? hello(name) : 'Hello,',
      'Someone asked to use this email address for an account, but it already has one.',
      `If it was you, sign in: ${link('sign-in')}, or choose a new password: ${link('forgot-password')}`,
      'If it was not you, you can ignore this email. Nothing has changed.',
    ),
  }),
  resetPassword: (name: string, token: string) => ({
    subject: 'Choose a new password',
    html: page(
      hello(name),
      `Choose a new password here: ${link('reset-password', token)}`,
      'The link works once, for one hour. If you did not ask for it, ignore this email.',
    ),
  }),
  confirmNewEmail: (token: string) => ({
    subject: 'Confirm your new email address',
    html: page(
      'Hello,',
      `To use this email address for your account, confirm it: ${link('confirm-email-change', token)}`,
      'The link works once, for one hour. If you did not ask for it, ignore this email and do not use the link.',
    ),
  }),
  emailChangeAsked: (name: string) => ({
    subject: 'A change of email address was requested',
    html: page(
      hello(name),
      'Someone signed in to your account asked to move it to another email address. It moves when the link we sent there is used.',
      `If it was not you, choose a new password now, which also cancels the change: ${link('forgot-password')}`,
    ),
  }),
  // Nothing about what changed: the email provider keeps a copy (T1-27).
  somethingChanged: () => ({
    subject: 'Something changed in your account',
    html: page('Hello,', `Something changed in your account. Sign in to see it: ${link('sign-in')}`),
  }),
  applicationWaits: () => ({
    subject: 'A new application is waiting',
    html: page('Hello,', `A student sent an application. Sign in to see it: <a href="${siteUrl}/admin/collections/applications">${siteUrl}/admin/collections/applications</a>`),
  }),
  accountDeleted: (name: string) => ({
    subject: 'Your account was deleted',
    html: page(
      hello(name),
      'Your account, your saved courses and any applications you had not sent were deleted, as asked.',
      'Of each application you did send, we keep a short record (name, email, course, dates and outcome) until the legal period ends.',
      'If it was not you, contact us.',
    ),
  }),
  emailChanged: (name: string) => ({
    subject: 'Your email address was changed',
    html: page(hello(name), 'Your account now uses another email address, and this one no longer signs in. If it was not you, contact us.'),
  }),
}
