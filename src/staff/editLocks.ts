import type { CollectionBeforeValidateHook } from 'payload'

// Who holds an edit lock, and since when, is never what the request says: the caller holds it, and the database adapter fills
// in dates that are missing. Before validation, because `user` is a required field. /admin opens a lock past all hooks
// (`payload.db.create`), with the same two rules; its "Take over" button comes through here.
export const ownLock: CollectionBeforeValidateHook = ({ data = {}, req: { user } }) => {
  delete data.createdAt
  delete data.updatedAt
  if (user) data.user = { relationTo: user.collection, value: user.id }
  return data
}
