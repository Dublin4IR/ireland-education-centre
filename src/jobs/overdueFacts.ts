import type { CollectionSlug, Payload, TaskConfig } from 'payload'
import { escapeHtml } from '../accounts/emails'
import { siteUrl } from '../siteUrl'

const MOST = 50 // lines in one email, oldest first

type Fact = { slug: string; id: string; title: string; due: string }

// Published facts past their review date, oldest first (D-112). Every collection with a `reviewDue` field counts.
export const overdueFacts = async (payload: Payload): Promise<{ facts: Fact[]; total: number }> => {
  const found: Fact[] = []
  let total = 0
  for (const { slug, admin, flattenedFields } of payload.config.collections) {
    const has = (name: string) => flattenedFields.some((f) => f.name === name)
    if (!has('reviewDue')) continue
    const { docs, totalDocs } = await payload.find({
      collection: slug as CollectionSlug,
      where: {
        _status: { equals: 'published' },
        reviewDue: { less_than: new Date().toISOString() },
        // Nobody has to check a fact of a college or a course that is archived. No college at all is fine (a scholarship).
        ...(has('archivedAt') ? { archivedAt: { exists: false } } : {}),
        ...(has('partner') ? { 'partner.archivedAt': { exists: false } } : {}),
        ...(has('course') ? { 'course.archivedAt': { exists: false }, 'course.partner.archivedAt': { exists: false } } : {}),
      },
      sort: 'reviewDue',
      limit: MOST,
      depth: 1, // an offering has no title of its own, so it shows its course's
    })
    total += totalDocs
    for (const doc of docs as unknown as Record<string, unknown>[]) {
      const title = doc[admin.useAsTitle ?? 'id'] ?? doc.id
      const course = (doc.course as { title?: string } | undefined)?.title
      found.push({ slug, id: String(doc.id), title: String(slug === 'offerings' && course ? course : title), due: String(doc.reviewDue) })
    }
  }
  return { facts: found.sort((a, b) => a.due.localeCompare(b.due)).slice(0, MOST), total }
}

const day = new Intl.DateTimeFormat('en-IE', { dateStyle: 'medium', timeZone: 'Europe/Dublin' })

export const overdueFactsEmail: TaskConfig<'overdue-facts-email'> = {
  slug: 'overdue-facts-email',
  retries: 2,
  handler: async ({ req: { payload } }) => {
    const { facts, total } = await overdueFacts(payload)
    if (!total) return { output: {} }
    const people = async (role: 'editor' | 'admin') =>
      (await payload.find({ collection: 'users', where: { role: { equals: role }, deactivatedAt: { exists: false } }, pagination: false, depth: 0 })).docs
    const editors = await people('editor')
    const to = (editors.length ? editors : await people('admin')).map(({ email }) => email)
    if (!to.length) return { output: {} }
    const lines = facts.map(
      ({ slug, id, title, due }) =>
        `<li><a href="${siteUrl}/admin/collections/${slug}/${id}">${escapeHtml(title)}</a> (${slug}), due ${day.format(new Date(due))}</li>`,
    )
    try {
      await payload.sendEmail({
        to,
        subject: `${total} ${total === 1 ? 'fact needs' : 'facts need'} checking`,
        html: [
          '<p>Hello,</p>',
          '<p>These are past their review date. Open each one, check it against its source, then set a new checked date and publish.</p>',
          `<ul>${lines.join('\n')}</ul>`,
          total > facts.length ? `<p>These are the ${facts.length} oldest of ${total}.</p>` : '',
          '<p>Ireland Education Centre</p>',
        ].join('\n'),
      })
    } catch {
      throw new Error('The overdue facts email could not be sent') // the real error can hold addresses, and job errors are stored
    }
    return { output: {} }
  },
}
