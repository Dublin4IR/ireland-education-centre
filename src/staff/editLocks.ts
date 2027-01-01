import { Locked, type CollectionAfterReadHook, type CollectionBeforeValidateHook, type SanitizedConfig, type Where } from 'payload'
import { isStaff } from '../access'

// Who holds an edit lock, and since when, is never what the request says: the caller holds it, and the database adapter fills
// in dates that are missing. Before validation, because `user` is a required field. /admin opens a lock past all hooks
// (`payload.db.create`), with the same two rules; its "Take over" button comes through here.
export const ownLock: CollectionBeforeValidateHook = ({ data = {}, req: { user } }) => {
  delete data.createdAt
  delete data.updatedAt
  if (user) data.user = { relationTo: user.collection, value: user.id }
  return data
}

// "Document locked" says who to ask. Only Admins may read other staff, so Payload showed everybody else a code. Nothing but the name
// is given, only to who may change that entry, and only on the screens of /admin: an answer of the API (`payloadAPI` is 'REST'
// there) keeps the code.
export const nameHolder: CollectionAfterReadHook = async ({ doc, req }) => {
  const held = doc?.user?.value as string | { id: string } | undefined
  if (!held || req.payloadAPI !== 'local') return doc
  const { collections, config } = req.payload
  const what = doc.globalSlug ? config.globals.find((one) => one.slug === doc.globalSlug) : collections[doc.document?.relationTo as 'pages']?.config
  if (!req.user || (await what?.access.update({ req })) !== true) return doc
  const id = typeof held === 'object' ? held.id : held
  const row = await req.payload.db.findOne<{ id: string; name?: string }>({ collection: 'users', req, select: { name: true }, where: { id: { equals: id } } })
  return row?.name ? { ...doc, user: { ...doc.user, value: { id, email: row.name } } } : doc // that window shows `email`, and nothing else
}

// The save or delete that a lock stops. Payload says "Document with ID ... is currently locked by another user". Students can meet
// a lock too, on a row of theirs that staff have open: they keep those words and learn no name.
export const whoHasIt: NonNullable<SanitizedConfig['hooks']['afterError']>[number] = async ({ collection, error, req }) => {
  const id = error instanceof Locked && /^Document with ID (\S+) is currently locked/.exec(error.message)?.[1]
  if (!id || !isStaff(req.user)) return
  const where: Where = { and: [{ 'document.relationTo': { equals: collection?.slug } }, { 'document.value': { equals: id } }] }
  // Without `req`: its transaction has ended. So for `nameHolder` this is the server itself, which asks for this person.
  const [lock] = (await req.payload.find({ collection: 'payload-locked-documents', depth: 0, limit: 1, pagination: false, sort: '-updatedAt', user: req.user, where })).docs
  const name = (lock?.user.value as { email?: string } | undefined)?.email ?? 'Somebody else'
  const message = error.message.endsWith('deleted.')
    ? `Not deleted, because ${name} has this open now. Ask them to close it, then try again.`
    : `Not saved, because ${name} has this open now. Copy what you typed. When they have saved and closed it, load this page again and put your text in.`
  return { response: { errors: [{ message }] } }
}
