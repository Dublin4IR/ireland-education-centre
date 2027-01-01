import type { CollectionSlug, Field, PayloadRequest, SanitizedConfig } from 'payload'
import { isStaff } from '../access'
import { contentStaffField } from './access'
import { NO_NAME } from './words'

// Who saved a fact last, and in each of its versions who saved that one (D-110: old value, who, when). The server writes it in every
// save, a restored version included, whatever the request says. Nobody is signed in where a script saves, so there it is empty.
// The name and email as they were at that moment and not a link to the staff row: it says the same after somebody is renamed, switched
// off or deleted. The email too, because staff change their own name and two can have the same.
// Only Admin and Editor, after the 2-step code, may read it, filter or sort by it.
export const changedBy: Field = {
  name: 'changedBy',
  type: 'text',
  label: 'Last Changed By',
  access: { read: contentStaffField, create: () => false, update: () => false },
  hooks: { beforeChange: [({ req: { user } }) => (user?.collection === 'users' && isStaff(user) ? `${user.name} (${user.email})` : null)] },
  admin: { position: 'sidebar', readOnly: true, disableBulkEdit: true, placeholder: NO_NAME, condition: (_, __, { operation }) => operation !== 'create' },
}

// The page of one version says who saved it: Payload's comparison leaves the name out when the version before is by the same person.
// The list of them starts with the last saved one.
export const nameVersions = (config: SanitizedConfig) => {
  for (const { admin, flattenedFields } of config.collections) {
    if (!flattenedFields.some((field) => field.name === 'changedBy')) continue
    const { components } = admin
    const edit = { ...(components?.views?.edit as object | undefined), version: { Component: '/components/SavedBy#SavedBy' }, versions: { Component: '/components/SavedBy#NewestFirst' } }
    admin.components = { ...components, views: { ...components?.views, edit } } as typeof components
  }
}

// For that page, with the rules of whoever looks: somebody who may not read the version or the name gets null.
export const savedBy = async (req: PayloadRequest, collection: CollectionSlug, id: string): Promise<string | null> => {
  const found = await req.payload
    .findVersionByID({ collection, id, depth: 0, overrideAccess: false, req, select: { version: { changedBy: true } } as never, user: req.user })
    .catch(() => null) // Payload's own page says that there is no such version
  const { changedBy: name } = (found?.version ?? {}) as { changedBy?: string | null }
  return name === undefined ? null : name ? `Saved by ${name}` : NO_NAME
}
