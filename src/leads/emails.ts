import { siteUrl } from '../siteUrl'

// No name, company or message from the form goes into any of these (D-097): the alert for Sales says only that a
// request arrived, and the sign-up emails go to an address nobody has proved is theirs yet.
const page = (...paragraphs: string[]): string => ['Hello,', ...paragraphs, 'Ireland Education Centre'].map((p) => `<p>${p}</p>`).join('\n')
const link = (path: string, token?: string): string => {
  const url = `${siteUrl}${path}${token ? `?token=${encodeURIComponent(token)}` : ''}`
  return `<a href="${url}">${url}</a>`
}

export const leadEmails = {
  // Pages with a button: opening a link must change nothing, because mail scanners open links. The address is already
  // stored when this goes out (unconfirmed), so the email says so, and what happens next.
  confirmSignup: (token: string, marketing: boolean) => ({
    subject: 'Confirm your email address',
    html: page(
      'You asked to be told when this opens. We are keeping your email address for that, and we send you nothing until you confirm it.',
      `Confirm it here: ${link('/notify/confirm', token)}`,
      ...(marketing
        ? ['The form also had the box for news and offers ticked. If you confirm, you also agree to receive news and offers from us. If you did not tick it, do not confirm: use the link below instead.']
        : []),
      `If you did not ask for this, or want your address deleted now, use this link: ${link('/notify/unsubscribe', token)}`,
      'If you never confirm, we delete the address automatically after a while.',
    ),
  }),
  // Counts only, to Admin (doc 07 4.6 guard 3).
  cleanUpPaused: (c: Record<'quoteRequests' | 'signups', { found: number; limit: number; rows: number }>) => ({
    subject: 'Old leads clean-up paused: nothing was deleted',
    html: page(
      'The daily clean-up of old quote requests and sign-ups found far more than usual to delete, so it stopped before deleting anything. Nothing was deleted.',
      `Quote requests: ${c.quoteRequests.found} would go, out of ${c.quoteRequests.rows} (the limit is ${Math.floor(c.quoteRequests.limit)}).`,
      `Sign-ups: ${c.signups.found} would go, out of ${c.signups.rows} (the limit is ${Math.floor(c.signups.limit)}).`,
      'Check that the retention period in the settings is what you meant. The run is tried again tomorrow night. A screen to confirm a run that is right is still to be built; until then ask the engineer.',
    ),
  }),
  quoteAlert: () => ({
    subject: 'New quote request',
    html: page(`A new quote request is waiting. Open it in the staff area: ${link('/admin/collections/quote-requests')}`),
  }),
}
