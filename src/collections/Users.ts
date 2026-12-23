import type { CollectionConfig, Field } from 'payload'
import { adminOnly, adminOnlyField, adminOrSelf, denyAll, isStaff } from '../access'
import { staffForgotPassword } from '../accounts/endpoints'
import { signInLog } from '../signInLog'
import { resetTotp } from '../staff/resetTotp'
import { checkPasswordLength, guardStaffChange, onePersonAtATime, refuseDeactivated } from '../staff/rules'

const log = signInLog({ table: 'users', column: 'user_id' })

// Staff login (doc 07 4.1). 2-step is forced for every staff member (D-130).
export const Users: CollectionConfig = {
  slug: 'users',
  auth: { maxLoginAttempts: 5, lockTime: 10 * 60 * 1000 }, // 10 minutes; the 2-step codes use the same limits
  admin: { useAsTitle: 'email' },
  access: {
    create: adminOnly,
    read: adminOrSelf, // payload-totp wraps every rule; it keeps `me` open during 2-step setup
    update: adminOrSelf,
    delete: denyAll, // no hard delete of staff (D-144)
    readVersions: denyAll, // no versions on staff rows; Payload's default would let any signed-in user in
    unlock: adminOnly,
    admin: ({ req }) => isStaff(req.user),
  },
  hooks: {
    beforeOperation: [checkPasswordLength, onePersonAtATime, log.beforeOperation],
    beforeChange: [guardStaffChange],
    beforeLogin: [refuseDeactivated],
    afterLogin: [log.afterLogin],
  },
  endpoints: [resetTotp, staffForgotPassword],
  fields: [
    { name: 'name', type: 'text', required: true },
    {
      name: 'role',
      type: 'select',
      required: true,
      // `teacher` from Launch 2, `fineanswer` kept unused (D-119).
      options: ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'],
      access: { create: adminOnlyField, update: adminOnlyField },
    },
    {
      name: 'deactivatedAt',
      type: 'date',
      access: { create: adminOnlyField, update: adminOnlyField },
      admin: {
        position: 'sidebar',
        description: 'Set any date when a person leaves: access stops at once and the time of saving is stored. Clear it to let them back in.',
      },
    },
    {
      name: 'resetTotp',
      type: 'ui',
      admin: {
        condition: (data, _, { user }) => user?.collection === 'users' && user.role === 'admin' && !!data.id && data.id !== user.id,
        components: { Field: '/components/ResetTotpButton#ResetTotpButton' },
        disableListColumn: true,
      },
    },
    // Payload's own two fields take the date from the request; these do not.
    ...['createdAt', 'updatedAt'].map(
      (name): Field => ({ name, type: 'date', index: true, access: { create: () => false, update: () => false }, admin: { disableBulkEdit: true, hidden: true } }),
    ),
  ],
}
