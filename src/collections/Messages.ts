import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { check, index } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { CollectionConfig } from 'payload'
import { advisers, denyAll } from '../access'
import { messageEndpoints } from '../messages/messages'

// Rules Payload config cannot express (doc 07 4.5). They land in the migration.
export const messageChecks: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.messages,
    extraConfig: (t) => ({
      sender: check('messages_one_sender_check', sql`num_nonnulls(${t.senderUser}, ${t.senderAccount}) <= 1`),
      // For the staff inbox. IEC's own unread messages pile up (many are never opened), so they stay out of it.
      waiting: index('messages_waiting_idx').on(t.student).where(sql`${t.readAt} IS NULL AND ${t.senderAccount} IS NOT NULL`),
    }),
  })
  return schema
}

// One thread per student, answered by any Adviser (doc 07 4.5, D-129). Written and read by students only through the
// endpoints (4.10). The staff page is src/components/MessagesView.tsx.
export const Messages: CollectionConfig = {
  slug: 'messages',
  admin: { components: { views: { list: { Component: '/components/MessagesView#MessagesView' } } } },
  access: { create: denyAll, read: advisers, update: denyAll, delete: denyAll, readVersions: denyAll, unlock: denyAll },
  endpoints: messageEndpoints,
  indexes: [{ fields: ['student', 'createdAt'] }],
  fields: [
    // Not `required`: Payload blanks links on delete, which a NOT NULL column would refuse (G4).
    { name: 'student', type: 'relationship', relationTo: 'accounts' },
    { name: 'senderUser', type: 'relationship', relationTo: 'users' },
    { name: 'senderAccount', type: 'relationship', relationTo: 'accounts' },
    { name: 'body', type: 'textarea', required: true },
    { name: 'readAt', type: 'date' }, // by the student, or by any Adviser for a student's message
  ],
}
