import { sql } from '@payloadcms/db-postgres'
import { APIError, type CollectionBeforeDeleteHook, type CollectionBeforeOperationHook, type CollectionSlug, type PayloadRequest, type Where } from 'payload'
import { requireTx } from '../db/tables'
import { isUuid } from '../site/rules'

// Postgres would silently blank every link to a deleted row (doc 07 G4), so these hooks refuse first.
// They run for every delete: one row, many rows, and server code with access checks off.
export const neverDelete: CollectionBeforeDeleteHook = ({ collection }) => {
  throw new APIError(`Rows in ${collection.slug} are never deleted. Archive or unpublish instead.`, 409, undefined, true)
}

// The row is locked before anybody looks who uses it: a save that names it is waited for, and the statement after the lock sees it.
const lock = async (slug: string, id: number | string, req: PayloadRequest) =>
  (await requireTx(req)).execute(sql`SELECT 1 FROM ${sql.identifier(slug.replaceAll('-', '_'))} WHERE id = ${id} FOR UPDATE`)

// What the lists in /admin call a row. Only content collections are linked here, and whoever may delete one may read them all.
const named = async (slug: CollectionSlug, id: number | string, req: PayloadRequest) => {
  const title = req.payload.collections[slug].config.admin.useAsTitle
  const doc = (await req.payload.findByID({ collection: slug, id, depth: 0, draft: true, overrideAccess: true, req })) as unknown as Record<string, unknown>
  return title && title !== 'id' && doc[title] ? String(doc[title]) : undefined
}

export const refuseIfLinked =
  (field: string, ...from: CollectionSlug[]): CollectionBeforeDeleteHook =>
  async ({ collection: { slug, versions }, id, req }) => {
    await lock(slug, id, req)
    for (const collection of from) {
      const query = { collection, where: { [field]: { equals: id } }, overrideAccess: true, req }
      const one = { ...query, depth: 0, limit: 1, pagination: false, select: {} } as const
      // A change that waits in a draft is not in the row itself.
      const user = (await req.payload.find(one)).docs[0] ?? (req.payload.collections[collection].config.versions?.drafts && (await req.payload.find({ ...one, draft: true })).docs[0])
      if (!user) continue
      // Of many that an Admin picked in a list, this says which ones stay.
      const [by, kept] = [await named(collection, user.id, req), (await named(slug as CollectionSlug, id, req)) ?? 'this']
      throw new APIError(`Still used by ${collection}${by ? ` (${by})` : ''}, so ${kept} was not deleted. ${versions?.drafts ? 'Archive or unpublish it instead.' : 'Take it out there first, also in drafts.'}`, 409, undefined, true)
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

// "Unpublish" sends `_status` alone, and always works: only the status of the row changes, and the newest version, perhaps an unfinished
// draft, is saved as the draft it is. An ordinary save would write that draft into the row, and Payload, the database or the rules in
// college.ts (they look at `leaves`) may refuse it. Runs after `judge` (src/saves/openedVersion.ts), which takes `openedVersion` out.
export const takeOff: CollectionBeforeOperationHook = async ({ args, collection: { access, slug, versions }, operation, overrideAccess, req }) => {
  if (operation !== 'create' && operation !== 'update') return
  req.context.leaves = false // of the save before this one in the same request
  const { data, draft, id } = args as { data?: Record<string, unknown>; draft?: boolean; id?: string }
  if (!versions?.drafts || draft || data?._status !== 'draft' || Object.keys(data).length > 1 || !isUuid(id)) return
  if (!overrideAccess && !(await access.update({ data, id, req }))) return // Payload asks only after this, and refuses
  const tx = await requireTx(req)
  const { rowCount } = await tx.execute(sql`UPDATE ${sql.identifier(slug.replaceAll('-', '_'))} SET _status = 'draft', updated_at = now() WHERE id = ${id} AND _status = 'published'`)
  if (!rowCount) return
  req.context.leaves = true
  return { ...args, draft: true } as never
}
