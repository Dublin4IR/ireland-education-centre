import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { check, uniqueIndex } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { CollectionConfig } from 'payload'
import { denyAll, hasRole } from '../access'
import { slotEndpoints } from '../consultations/endpoints'

// Rules Payload config cannot express (doc 07 4.5). They land in the migration.
export const slotIndexes: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.consultation_slots,
    extraConfig: (t) => ({
      // A withdrawn slot does not count, so the Adviser can open that time again.
      adviserStart: uniqueIndex('consultation_slots_adviser_start_idx').on(t.adviser, t.startsAt).where(sql`${t.cancelledAt} IS NULL`),
      bookedFor: check('consultation_slots_booked_for_check', sql`${t.bookedByStaff} IS NULL OR ${t.bookedBy} IS NOT NULL`),
    }),
  })
  return schema
}

// Consultation times (doc 07 4.5). Every write goes through the endpoints (G12, 4.10): Payload's own update writes the
// whole row back from an old read, which could undo a booking made meanwhile. Students read through endpoints that name
// each column, because the row holds the Meet link. The staff page is src/components/ConsultationsView.tsx.
export const ConsultationSlots: CollectionConfig = {
  slug: 'consultation-slots',
  labels: { singular: 'Consultation', plural: 'Consultations' },
  admin: { components: { views: { list: { Component: '/components/ConsultationsView#ConsultationsView' } } } },
  access: {
    create: denyAll,
    read: ({ req: { user } }) => {
      if (hasRole(user, 'admin')) return true
      return hasRole(user, 'adviser') ? { adviser: { equals: user!.id } } : false
    },
    update: denyAll,
    delete: denyAll,
    readVersions: denyAll,
    unlock: denyAll,
  },
  endpoints: slotEndpoints,
  fields: [
    { name: 'adviser', type: 'relationship', relationTo: 'users' },
    { name: 'startsAt', type: 'date', required: true, index: true }, // the lists of times to come
    { name: 'lengthMinutes', type: 'number', required: true, defaultValue: 30 },
    { name: 'meetLink', type: 'text', required: true },
    { name: 'bookedBy', type: 'relationship', relationTo: 'accounts' },
    { name: 'bookedByStaff', type: 'relationship', relationTo: 'users' }, // who booked it for the student (D-208); empty when the student did
    { name: 'bookedAt', type: 'date' },
    { name: 'cancelledAt', type: 'date' }, // withdrawn, or a closed row that keeps the old link of a booking (`giveSlot`). With `bookedAt`: a student has had this link
  ],
}
