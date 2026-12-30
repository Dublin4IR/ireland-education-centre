import { APIError, type CollectionBeforeDeleteHook, type CollectionSlug } from 'payload'

// Postgres would silently blank every link to a deleted row (doc 07 G4), so these hooks refuse first.
// They run for every delete: one row, many rows, and server code with access checks off.
export const neverDelete: CollectionBeforeDeleteHook = ({ collection }) => {
  throw new APIError(`Rows in ${collection.slug} are never deleted. Archive or unpublish instead.`, 409, undefined, true)
}

export const refuseIfLinked =
  (field: string, ...from: CollectionSlug[]): CollectionBeforeDeleteHook =>
  async ({ collection: { versions }, id, req }) => {
    for (const collection of from) {
      const query = { collection, where: { [field]: { equals: id } }, overrideAccess: true, req }
      const { totalDocs } = await req.payload.count(query)
      // A change that waits in a draft is not in the row itself.
      const waits = !totalDocs && req.payload.collections[collection].config.versions?.drafts && (await req.payload.find({ ...query, draft: true, depth: 0, limit: 1, pagination: false })).docs.length
      if (totalDocs || waits) throw new APIError(`Still used by ${collection}. ${versions?.drafts ? 'Archive or unpublish instead.' : 'Take it out there first, also in drafts.'}`, 409, undefined, true)
    }
  }
