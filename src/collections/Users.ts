import type { CollectionConfig, Field } from 'payload'
import { adminOnly, adminOnlyField, adminOrSelf, denyAll, isStaff } from '../access'
import { staffForgotPassword } from '../accounts/endpoints'
import { clearAfterReset, clearAfterUnlock, COOKIES, countTry, countVisitor, giveBackVisit, LOCK_TIME, refuseOtherSites, sameAnswer } from '../accounts/tries'
import { signInLog } from '../signInLog'
import { resetTotp } from '../staff/resetTotp'
import { checkPasswordLength, finishStaffChange, guardStaffChange, onePersonAtATime, refuseDeactivated, refuseOwnUnlock } from '../staff/rules'

const log = signInLog({ table: 'users', column: 'user_id' })

// Staff login (doc 07 4.1). 2-step is forced for every staff member (D-130).
export const Users: CollectionConfig = {
  slug: 'users',
  // The 5 is for the 2-step codes only: payload-totp reads it here. Passwords get MAX_TRIES (src/accounts/tries.ts).
  auth: { maxLoginAttempts: 5, lockTime: LOCK_TIME, cookies: COOKIES }, // the 2-step cookie takes the same setting
  lockDocuments: false, // an edit lock could keep an Admin from switching somebody off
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
    beforeOperation: [refuseOtherSites, refuseOwnUnlock, checkPasswordLength, onePersonAtATime, countVisitor, log.beforeOperation, countTry],
    beforeChange: [guardStaffChange],
    afterChange: [finishStaffChange],
    beforeLogin: [refuseDeactivated],
    afterLogin: [log.afterLogin, giveBackVisit],
    afterOperation: [clearAfterUnlock, clearAfterReset],
    afterError: [sameAnswer],
  },
  endpoints: [resetTotp, staffForgotPassword],
  fields: [
    // First, so that it is there as soon as the page is: Payload draws a field only once it comes into sight.
    { name: 'opened', type: 'ui', admin: { components: { Field: '/components/OpenedVersion#OnStaffPage' }, disableListColumn: true } },
    { name: 'name', type: 'text', required: true },
    // For a new password or email of one's own. guardStaffChange checks it and takes it out: no column, in no answer.
    {
      name: 'currentPassword',
      type: 'text',
      virtual: true,
      admin: {
        condition: (data, _, { user }) => !!data.id && data.id === user?.id,
        components: { Field: '/components/CurrentPassword#CurrentPassword' },
        disableListColumn: true,
        disableListFilter: true,
        disableBulkEdit: true,
      },
    },
    // On every page: one's own and a colleague's.
    { name: 'forgetPassword', type: 'ui', admin: { components: { Field: '/components/ForgetPassword#ForgetPassword' }, disableListColumn: true } },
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
        condition: (_, __, { operation }) => operation !== 'create', // it would be dropped (guardStaffChange)
        position: 'sidebar',
        description: 'Set any date when a person leaves: access stops at once and the time of saving is stored. To let them back in, clear it and set a new password ("Change Password") in the same save.',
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
