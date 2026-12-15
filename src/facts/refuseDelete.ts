import { APIError, type CollectionBeforeDeleteHook, type CollectionSlug } from 'payload'

// Postgres would silently blank every link to a deleted row (doc 07 G4), so these hooks refuse first.
// They run for every delete: one row, many rows, and server code with access checks off.
export const neverDelete: CollectionBeforeDeleteHook = ({ collection }) => {
  throw new APIError(`Rows in ${collection.slug} are never deleted. Archive or unpublish instead.`, 409, undefined, true)
}

export const refuseIfLinked =
  (field: string, ...from: CollectionSlug[]): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    for (const collection of from) {
      const { totalDocs } = await req.payload.count({ collection, where: { [field]: { equals: id } }, overrideAccess: true, req })
      if (totalDocs) throw new APIError(`Still used by ${collection}. Archive or unpublish instead.`, 409, undefined, true)
    }
  }
