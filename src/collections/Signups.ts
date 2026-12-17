import { uniqueIndex } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { CollectionBeforeChangeHook, CollectionConfig, FieldAccess } from 'payload'
import { adminOnly, denyAll, hasRole } from '../access'
import { cleanEmail } from '../accounts/rules'
import { signupEndpoints } from '../leads/endpoints'

const never: FieldAccess = () => false
const system = { create: never, update: never }

const lowercase: CollectionBeforeChangeHook = ({ data }) => {
  if (data.email) data.email = cleanEmail(data.email)
  return data
}

// Notify-me sign-ups (doc 07 4.3). Written only by the endpoints below (G12, T1-11), read by Admin alone, never
// changed by anyone: unsubscribing, the leads job and the privacy tool delete the row.
export const Signups: CollectionConfig = {
  slug: 'signups',
  admin: {
    useAsTitle: 'email',
    defaultColumns: ['email', 'pillar', 'confirmedAt', 'createdAt'],
    listSearchableFields: ['email'],
    hidden: ({ user }) => !hasRole(user as never, 'admin'),
  },
  access: {
    create: denyAll,
    read: adminOnly,
    update: denyAll,
    delete: denyAll,
    readVersions: denyAll,
    unlock: denyAll,
  },
  endpoints: signupEndpoints,
  hooks: { beforeChange: [lowercase] },
  fields: [
    { name: 'email', type: 'email', required: true, access: system },
    { name: 'pillar', type: 'select', required: true, options: ['1', '2', '3', '4', '5'], index: true, access: system },
    { name: 'isAdult', type: 'checkbox', required: true, access: system, validate: (value: unknown) => value === true || 'Must be 18 or older.' },
    { name: 'marketingConsent', type: 'checkbox', required: true, defaultValue: false, access: system },
    { name: 'confirmedAt', type: 'date', access: system },
    // Only the hash of the secret in the email links (doc 07 4.3). Never shown, never read.
    { name: 'unsubscribeTokenHash', type: 'text', required: true, unique: true, hidden: true, access: { ...system, read: never } },
  ],
}

// One sign-up per list; it also serves the privacy search by email (doc 07 4.3).
export const signupIndexes: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({ table: schema.tables.signups, extraConfig: (t) => ({ onePerList: uniqueIndex('signups_email_pillar_idx').on(t.email, t.pillar) }) })
  return schema
}
