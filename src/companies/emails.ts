import { siteUrl } from '../siteUrl'

export const INVITE_DAYS = 7

// The address has proved nothing yet, so nothing anyone typed goes into it: not the company name, not a person's name.
// The page behind the link shows the company. It acts on a button only, because mail scanners open links.
export const inviteEmail = (token: string) => {
  const url = `${siteUrl}/account/company/accept?token=${encodeURIComponent(token)}`
  return {
    subject: 'You are invited to a company account',
    html: [
      'Hello,',
      'You have been invited to a company account with Ireland Education Centre.',
      `To accept, open this link within ${INVITE_DAYS} days and press the button: <a href="${url}">${url}</a>`,
      'The link works once. If you did not expect this email, ignore it and do not use the link.',
      'Ireland Education Centre',
    ]
      .map((p) => `<p>${p}</p>`)
      .join('\n'),
  }
}
