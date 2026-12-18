import type { TaskConfig } from 'payload'
import { deleteExpiredInvites } from '../companies/data'
import { deleteOldLeads, TooManyToDelete } from '../leads/data'
import { leadEmails } from '../leads/emails'

// Daily 03:00 (system design 5). The rules are in deleteOldLeads. A run over the cap deletes nothing, emails every active
// Admin the counts (no names), and fails, so Vercel shows it. No retries: the five-minute queue run would send the same
// email again and again; tomorrow's run looks again. Expired company invites go first and are not capped: each one is
// a link that ended over a week ago, and a paused leads run must not keep them.
export const deleteOldLeadsTask: TaskConfig<'delete-old-leads'> = {
  slug: 'delete-old-leads',
  retries: 0,
  handler: async ({ req: { payload } }) => {
    await deleteExpiredInvites(payload.db.drizzle)
    try {
      await deleteOldLeads(payload)
    } catch (error) {
      if (!(error instanceof TooManyToDelete)) throw error
      const { docs } = await payload.find({ collection: 'users', where: { role: { equals: 'admin' }, deactivatedAt: { exists: false } }, pagination: false, depth: 0 })
      const to = docs.map(({ email }) => email)
      const told = to.length > 0 && (await payload.sendEmail({ to, ...leadEmails.cleanUpPaused(error.counts) }).then(() => true, () => false))
      if (!told) payload.logger.error('delete-old-leads was paused by its cap and Admin could not be emailed') // the job still fails below
      throw new Error(error.message, { cause: error }) // counts only
    }
    return { output: {} }
  },
}
