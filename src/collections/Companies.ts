import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { check, uniqueIndex } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { CollectionConfig, FieldAccess } from 'payload'
import { denyAll, hasRole } from '../access'
import { companyEndpoints } from '../companies/endpoints'

const never: FieldAccess = () => false
const system = { create: never, update: never }
const salesAndAdmin = ({ req }: { req: { user?: unknown } }) => hasRole(req.user as never, 'admin', 'sales')
const hidden = ({ user }: { user: unknown }) => !hasRole(user as never, 'admin', 'sales')
// Payload's own column, named here because it lets a person PATCH it otherwise.
const createdAt = { name: 'createdAt', type: 'date', index: true, access: system, admin: { disableBulkEdit: true, hidden: true } } as const

// Company accounts (doc 07 4.4, T1-32). Made only by the invite from a quote (src/companies/endpoints.ts). Sales and Admin
// read them and change the name and the two Launch 2 switches. Company people never use these rules: their pages and
// endpoints look up their membership themselves.
export const Companies: CollectionConfig = {
  slug: 'companies',
  admin: { useAsTitle: 'name', hidden },
  access: { create: denyAll, read: salesAndAdmin, update: salesAndAdmin, delete: denyAll, readVersions: denyAll, unlock: denyAll },
  fields: [
    { name: 'name', type: 'text', required: true, maxLength: 200 },
    { name: 'mainContactAccount', type: 'relationship', relationTo: 'accounts', access: system, admin: { hidden: true } }, // nothing writes it any more; round 6 drops it
    { name: 'trusted', type: 'checkbox', defaultValue: false }, // Launch 2 (D-114)
    { name: 'blocked', type: 'checkbox', defaultValue: false },
    { name: 'emptySince', type: 'date', access: system, admin: { readOnly: true, description: 'Nobody has been in this company and no invite has been open since then. Set by the nightly clean-up, which deletes the company after the period in the retention settings.' } },
    createdAt,
    // Its people, invites and quotes, with the buttons of Sales. Stores nothing.
    { name: 'people', type: 'ui', admin: { components: { Field: '/components/CompanyPeople#CompanyPeople' } } },
  ],
}

// Who is in which company, and the invites still waiting (doc 07 4.4). Written only by the endpoints, which hold the
// last-admin rule (G12) under a lock on the company row. Not in the menu: Sales sees them on the company's page.
export const CompanyMembers: CollectionConfig = {
  slug: 'company-members',
  admin: { useAsTitle: 'inviteEmail', hidden: true },
  access: { create: denyAll, read: salesAndAdmin, update: denyAll, delete: denyAll, readVersions: denyAll, unlock: denyAll },
  endpoints: companyEndpoints,
  fields: [
    // Not `required`: Payload blanks links on delete, which a NOT NULL column would refuse (G4).
    { name: 'company', type: 'relationship', relationTo: 'companies', access: system },
    { name: 'account', type: 'relationship', relationTo: 'accounts', access: system }, // empty until the invite is accepted
    { name: 'inviteEmail', type: 'email', access: system }, // lowercase; cleared on accept
    { name: 'memberRole', type: 'select', required: true, options: ['company_admin', 'member'], access: system },
    { name: 'inviteTokenHash', type: 'text', unique: true, hidden: true, access: { ...system, read: never } },
    { name: 'inviteExpiresAt', type: 'date', access: system },
    { name: 'inviteFailedAt', type: 'date', access: system }, // its email was given up: `markFailed` in src/email/mail.ts
    createdAt,
  ],
}

// Rules Payload config cannot express (doc 07 4.4). Named with the table, so no other table can pick the same name.
export const companyIndexes: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.company_members,
    extraConfig: (t) => ({
      once: uniqueIndex('company_members_company_account_idx').on(t.company, t.account),
      // One waiting invite per address and company: a second invite renews the first.
      waiting: uniqueIndex('company_members_waiting_email_idx').on(t.company, t.inviteEmail).where(sql`${t.account} IS NULL`),
      onePerson: check('company_members_one_check', sql`num_nonnulls(${t.account}, ${t.inviteEmail}) = 1`),
    }),
  })
  return schema
}
