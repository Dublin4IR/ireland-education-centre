import { siteUrl } from '../siteUrl'

export const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

// Pages the designer builds later. Each reads `token` from its address and posts it to the matching endpoint on a
// button press, never on load: mail scanners open links.
const link = (path: string, token?: string): string => {
  const url = `${siteUrl}/account/${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`
  return `<a href="${url}">${url}</a>`
}

const staffLink = (collection: string): string => {
  const url = `${siteUrl}/admin/collections/${collection}`
  return `<a href="${url}">${url}</a>`
}

const page = (greeting: string, ...paragraphs: string[]): string =>
  [greeting, ...paragraphs, 'Ireland Education Centre'].map((p) => `<p>${p}</p>`).join('\n')

const longDay = new Intl.DateTimeFormat('en-IE', { dateStyle: 'long', timeZone: 'Europe/Dublin' })

// The name is whatever the person typed, so it goes only to addresses they have proved are theirs.
// Otherwise sign-up would send a stranger's text to anyone.
const hello = (name: string): string => `Hello ${escapeHtml(name)},`

// To the Adviser of a booked time that was cancelled.
const NEW_LINK = 'To offer it again, open it again with a new Google Meet link: the student has had the old one.'

export const emails = {
  confirm: (token: string) => ({
    subject: 'Confirm your email address',
    html: page(
      'Hello,',
      `To finish creating your account, confirm this email address: ${link('confirm', token)}`,
      'If you did not sign up, ignore this email and do not use the link.',
    ),
  }),
  alreadyRegistered: (name: string) => ({
    subject: 'You already have an account',
    html: page(
      hello(name),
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
  staffReset: (name: string, token: string) => ({
    subject: 'Choose a new password',
    html: page(hello(name), `Somebody asked for a new password for your staff account. To choose one: <a href="${siteUrl}/admin/reset/${token}">${siteUrl}/admin/reset/${token}</a>`, 'The link works for one hour. If it was not you, you need not do anything: your password stays as it is.'),
  }),
  // An Admin changed a colleague's login. `what`: which parts, as `logStaffChange` names them.
  staffChanged: (name: string, what: string) => {
    const did = what.split(' ')
    const parts = { email: 'your email address', password: 'your password', code: 'your 2-step login' }
    return {
      subject: 'Your staff login was changed',
      html: page(
        hello(name),
        `An Admin changed this on your staff login: ${Object.entries(parts).flatMap(([part, words]) => (did.includes(part) ? [words] : [])).join(', ')}.`,
        ...(did.includes('email') ? ['From now on only the new email address signs in.'] : []),
        'If you did not expect this, tell another Admin at once.',
      ),
    }
  },
  somethingChanged: () => ({
    subject: 'Something changed in your account',
    html: page('Hello,', `Something changed in your account. Sign in to see it: ${link('sign-in')}`),
  }),
  applicationWaits: () => ({
    subject: 'A new application is waiting',
    html: page('Hello,', `A student sent an application. Sign in to see it: ${staffLink('applications')}`),
  }),
  accountDeleted: (name: string) => ({
    subject: 'Your account was deleted',
    html: page(
      hello(name),
      'Your account, your saved courses, your bookings and messages, any applications you had not sent, and any quote requests and sign-ups for news made with this email address were deleted, as asked.',
      'Applications that were still open are withdrawn. Of each application you did send, we keep a short record (name, email, course, dates and outcome) and any proof of enrolment until the legal period ends.',
      'If it was not you, contact us.',
    ),
  }),
  // The unused-accounts job (doc 07 7.1), to students and company people. The account goes on the first night after `until`.
  unusedAccount: (name: string, until: Date) => ({
    subject: 'Your account will be deleted if you do not use it',
    html: page(
      hello(name),
      `You have not signed in to your account for a long time. We do not keep accounts that nobody uses, so we delete it, with everything in it, unless you sign in before ${longDay.format(until)}.`,
      `To keep it, sign in: ${link('sign-in')}. If you forgot your password, choose a new one: ${link('forgot-password')}`,
      'If you do not need it any more, you do not have to do anything. Of applications you sent, we keep a short record and any proof of enrolment until the legal period ends.',
    ),
  }),
  companyAccountDeleted: (name: string) => ({
    subject: 'Your account was deleted',
    html: page(
      hello(name),
      "Your account, the record of your sign-ins and your place in each company were deleted, as asked. The company's quote requests stay while someone is still in it.",
      'If it was not you, contact us.',
    ),
  }),
  emailChanged: (name: string) => ({
    subject: 'Your email address was changed',
    html: page(hello(name), 'Your account now uses another email address, and this one no longer signs in. If it was not you, contact us.'),
  }),
  // Consultations (doc 06 4.3) and messages (T1-27): the time at most. Never the Meet link, the text or who the other
  // person is, because the email provider keeps copies in the US.
  slotBooked: (name: string, time: string, to: 'student' | 'staff') => ({
    subject: 'Consultation booked',
    html: page(
      hello(name),
      `A consultation is booked for ${time}.`,
      to === 'student' ? `The meeting link is in your account, where you can also cancel until the start: ${link('sign-in')}` : `See it here: ${staffLink('consultation-slots')}`,
    ),
  }),
  bookingCancelled: (name: string, time: string, to: 'student' | 'staff') => ({
    subject: 'Consultation cancelled',
    html: page(
      hello(name),
      to === 'student' ? `You cancelled your consultation on ${time}.` : `The consultation on ${time} was cancelled, and the time is closed. ${NEW_LINK}`,
      to === 'student' ? `You can book another one here: ${link('sign-in')}` : `See your times here: ${staffLink('consultation-slots')}`,
    ),
  }),
  // To the student, when staff did it for them.
  bookedForYou: (name: string, time: string) => ({
    subject: 'Consultation booked',
    html: page(
      hello(name),
      `We booked a consultation for you on ${time}.`,
      `The meeting link is in your account. If the time does not suit you, you can cancel there until the start: ${link('sign-in')}`,
    ),
  }),
  cancelledForYou: (name: string, time: string) => ({
    subject: 'Consultation cancelled',
    html: page(hello(name), `We cancelled your consultation on ${time} for you.`, `You can book another one here: ${link('sign-in')}`),
  }),
  // To the student, when the Adviser or the link is another one.
  consultationChanged: (name: string, time: string) => ({
    subject: 'Your consultation has changed',
    html: page(
      hello(name),
      `We changed something in your consultation on ${time}. The time stays the same.`,
      `Please use the meeting link that is in your account now, not one you saved before: ${link('sign-in')}`,
    ),
  }),
  slotWithdrawn: (name: string, time: string, to: 'student' | 'staff') => ({
    subject: 'Consultation cancelled by us',
    html: page(
      hello(name),
      to === 'student' ? `We are sorry: we had to cancel your consultation on ${time}.` : `An Admin withdrew your consultation time on ${time}. ${NEW_LINK}`,
      to === 'student' ? `Please book another time here: ${link('sign-in')}` : `See your times here: ${staffLink('consultation-slots')}`,
    ),
  }),
  newMessage: (name: string, to: 'student' | 'staff') => ({
    subject: 'You have a new message',
    html: page(
      hello(name),
      to === 'student' ? `There is a new message for you. Sign in to read it: ${link('sign-in')}` : `A student sent a message. Sign in to read it: ${staffLink('messages')}`,
    ),
  }),
}
