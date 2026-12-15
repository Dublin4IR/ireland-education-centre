import type { Access, CollectionConfig, FieldAccess, Where } from 'payload'
import { totpAccess } from 'payload-totp'
import { adminOnly, denyAll, hasRole, isStaff } from '../access'

// Admin and Editor write public content and see drafts; everyone else reads like the public (user model 2.1).
const contentStaff: Access = ({ req }) => hasRole(req.user, 'admin', 'editor')

// The public `read` opt-out below removes the 2-step check, so the staff branch puts it back (doc 07 G13).
const publicRead = (rows: Where | true): Access => {
  const staffRead = totpAccess((args) => contentStaff(args) || rows)
  return (args) => (isStaff(args.req.user) ? staffRead(args) : rows)
}

const contentStaffTotp = totpAccess(contentStaff)
// Field rules sit outside the 2-step wrapper and an update answers with the row, so both are checked here.
export const contentStaffField: FieldAccess = async ({ req }) => (await contentStaffTotp({ req })) === true

// Every content collection: the public reads `rows`, Admin and Editor write, only Admin deletes.
export const contentAccess = (rows: Where | true): Pick<CollectionConfig, 'access' | 'custom'> => ({
  access: {
    create: contentStaff,
    read: publicRead(rows),
    update: contentStaff,
    delete: adminOnly,
    readVersions: contentStaff,
    unlock: denyAll,
  },
  custom: { totp: { disableAccessWrapper: { read: true } } },
})

// Staff only: no public read, so the 2-step wrapper stays on every operation.
export const contentStaffAccess: CollectionConfig['access'] = {
  create: contentStaff,
  read: contentStaff,
  update: contentStaff,
  delete: adminOnly,
  readVersions: contentStaff,
  unlock: denyAll,
}

export const PUBLISHED: Where = { _status: { equals: 'published' } }
// A partner the public may see. `path` is how to reach it from the row being read ('' for partners itself).
export const livePartner = (path = ''): Where[] => [
  { [`${path}_status`]: { equals: 'published' } },
  { [`${path}archivedAt`]: { exists: false } },
]
