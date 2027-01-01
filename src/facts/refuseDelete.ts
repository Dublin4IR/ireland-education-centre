import { sql } from '@payloadcms/db-postgres'
import { APIError, type CollectionBeforeDeleteHook, type CollectionSlug, type PayloadRequest, type Where } from 'payload'
import { requireTx } from '../db/tables'

// Postgres would silently blank every link to a deleted row (doc 07 G4), so these hooks refuse first.
// They run for every delete: one row, many rows, and server code with access checks off.
export const neverDelete: CollectionBeforeDeleteHook = ({ collection }) => {
  throw new APIError(`Rows in ${collection.slug} are never deleted. Archive or unpublish instead.`, 409, undefined, true)
}

// The row is locked before anybody looks who uses it: a save that names it is waited for, and the statement after the lock sees it.
const lock = async (slug: string, id: number | string, req: PayloadRequest) =>
  (await requireTx(req)).execute(sql`SELECT 1 FROM ${sql.identifier(slug.replaceAll('-', '_'))} WHERE id = ${id} FOR UPDATE`)

export const refuseIfLinked =
  (field: string, ...from: CollectionSlug[]): CollectionBeforeDeleteHook =>
  async ({ collection: { slug, versions }, id, req }) => {
    await lock(slug, id, req)
    for (const collection of from) {
      const query = { collection, where: { [field]: { equals: id } }, overrideAccess: true, req }
      const { totalDocs } = await req.payload.count(query)
      // A change that waits in a draft is not in the row itself.
      const waits = !totalDocs && req.payload.collections[collection].config.versions?.drafts && (await req.payload.find({ ...query, draft: true, depth: 0, limit: 1, pagination: false })).docs.length
      if (totalDocs || waits) throw new APIError(`Still used by ${collection}. ${versions?.drafts ? 'Archive or unpublish instead.' : 'Take it out there first, also in drafts.'}`, 409, undefined, true)
    }
  }

// Payload deletes the versions with the row, and every fact keeps its history (D-110).
const refuseIfPublished =
  (words: string, about: (id: number | string) => Where, from?: CollectionSlug): CollectionBeforeDeleteHook =>
  async ({ collection, id, req }) => {
    await lock(collection.slug, id, req)
    const where: Where = { and: [about(id), { 'version._status': { equals: 'published' } }] }
    const { totalDocs } = await req.payload.countVersions({ collection: from ?? (collection.slug as CollectionSlug), where, overrideAccess: true, req })
    if (totalDocs) throw new APIError(words, 409, undefined, true)
  }
export const keepHistory = refuseIfPublished('This was on the site, so its history is kept. Unpublish it instead.', (id) => ({ parent: { equals: id } }))
// Otherwise the old published version in the history loses its button.
export const keepUsedLink = refuseIfPublished('An Essentials entry that was on the site used this link, so it is kept.', (id) => ({ 'version.shortLink': { equals: id } }), 'essentials')

// Payload's own option to unpublish writes over the published version instead of adding one. Our screens never send it, and a request
// made by hand is an ordinary save without it.
export const keepVersions = ({ args = {} }: { args?: object }) => void Reflect.deleteProperty(args, 'unpublishAllLocales')
