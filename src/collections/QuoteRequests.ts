import { index } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { PostgresAdapter } from '@payloadcms/db-postgres'
import type { CollectionBeforeChangeHook, CollectionConfig, FieldAccess } from 'payload'
import { denyAll, hasRole } from '../access'
import { cleanEmail } from '../accounts/rules'
import { requestQuote } from '../leads/endpoints'

const never: FieldAccess = () => false
const system = { create: never, update: never }
const salesAndAdmin = ({ req }: { req: { user?: unknown } }) => hasRole(req.user as never, 'admin', 'sales')

// `acted_on` is when the status first left `new` (doc 07 4.3): the leads job counts the retention time from it.
// Set back to `new` and it is cleared, so the quote is treated as un-actioned again.
const stampAction: CollectionBeforeChangeHook = ({ data, originalDoc, operation }) => {
  if (data.email) data.email = cleanEmail(data.email)
  if (operation === 'update' && data.status && data.status !== originalDoc?.status) {
    data.actedOn = data.status === 'new' ? null : (originalDoc?.actedOn ?? new Date().toISOString())
  }
  return data
}

// Corporate quote requests (doc 07 4.3). Written only by POST /api/quote-requests/submit (G12, T1-12). Admin and Sales
// read them and change the status; nobody deletes them one by one: the leads job and the privacy tool do (G12).
export const QuoteRequests: CollectionConfig = {
  slug: 'quote-requests',
  admin: {
    useAsTitle: 'companyName',
    defaultColumns: ['companyName', 'topic', 'status', 'pillar', 'createdAt'],
    listSearchableFields: ['companyName', 'contactName', 'email'],
    hidden: ({ user }) => !hasRole(user as never, 'admin', 'sales'),
  },
  access: {
    create: denyAll,
    read: salesAndAdmin,
    update: salesAndAdmin,
    delete: denyAll,
    readVersions: denyAll,
    unlock: denyAll,
  },
  endpoints: [requestQuote],
  hooks: { beforeChange: [stampAction] },
  fields: [
    { name: 'companyName', type: 'text', required: true, access: system },
    { name: 'contactName', type: 'text', required: true, access: system },
    { name: 'email', type: 'email', required: true, index: true, access: system },
    { name: 'teamSize', type: 'number', access: system },
    // A label copied from the list in site settings, or "Other" (D-200). Copied, so editing the list leaves old quotes alone.
    { name: 'topic', type: 'text', required: true, access: system },
    { name: 'topicOther', type: 'text', maxLength: 200, access: system },
    { name: 'message', type: 'textarea', maxLength: 2000, access: system },
    { name: 'status', type: 'select', required: true, defaultValue: 'new', options: ['new', 'contacted', 'won', 'lost'] },
    { name: 'actedOn', type: 'date', access: system },
    // Always 4 today (corporate training). A field, so the staff list can filter by pillar (T1-20).
    // Payload's own column, named here because it lets Sales PATCH it otherwise, and the leads job counts from it.
    { name: 'createdAt', type: 'date', index: true, access: system, admin: { disableBulkEdit: true, hidden: true } },
    { name: 'pillar', type: 'select', required: true, defaultValue: '4', options: ['1', '2', '3', '4', '5'], index: true, access: system },
    // Set when Sales invites the company or links the quote to one (src/companies/endpoints.ts). The quote then stays with the company (D-162).
    { name: 'company', type: 'relationship', relationTo: 'companies', access: system },
    // IEC's reply, which the company admin reads on the company page next to the status. Sales and Admin write it.
    {
      name: 'companyNote',
      type: 'textarea',
      maxLength: 2000,
      admin: { description: "The company's own admins read this note, as written, on their company page. Keep anything meant only for IEC out of it." },
    },
    // Which company it belongs to, the invite and the link (system design 4.4). Stores nothing; the endpoints check Sales or
    // Admin and 2-step.
    { name: 'inviteCompany', type: 'ui', admin: { components: { Field: '/components/CompanyPeople#QuoteCompany' } } },
  ],
}

// Doc 07 4.3: the staff list filters by status, newest first. Named here because Payload's own name for a compound
// index leaves out the table, and two tables could pick the same one.
export const quoteIndexes: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({ table: schema.tables.quote_requests, extraConfig: (t) => ({ byStatus: index('quote_requests_status_created_at_idx').on(t.status, t.createdAt) }) })
  return schema
}
