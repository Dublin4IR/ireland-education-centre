import type { CollectionConfig } from 'payload'
import { adminOnly, adminOnlyField, adminOrSelf, denyAll } from '../access'

// Staff login (doc 07 4.1). 2-step is forced for every staff member (D-130).
export const Users: CollectionConfig = {
  slug: 'users',
  auth: true,
  admin: { useAsTitle: 'email' },
  access: {
    create: adminOnly,
    read: adminOrSelf, // payload-totp wraps every rule; it keeps `me` open during 2-step setup
    update: adminOrSelf,
    delete: denyAll, // no hard delete of staff (D-144)
    readVersions: denyAll, // no versions on staff rows; Payload's default would let any signed-in user in
    unlock: adminOnly,
    admin: ({ req }) => req.user?.collection === 'users',
  },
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
  ],
}
