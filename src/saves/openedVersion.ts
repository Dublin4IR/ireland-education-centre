import { sql } from '@payloadcms/db-postgres'
import { type CollectionBeforeOperationHook, type GlobalBeforeOperationHook, type SanitizedConfig, type Where } from 'payload'
import * as facts from '../collections/facts'
import { requireTx } from '../db/tables'
import { isUuid } from '../site/rules'
import { judgeStaff } from '../staff/rules'
import { changed, iso } from './changed'

// A staff form sends with each save the `updatedAt` its page was opened with (src/components/OpenedVersion.tsx), as
// `openedVersion` next to the fields. When the row has changed since, the save is refused, so nobody undoes a colleague's
// work unseen. Without the value (our scripts, the loader, "Edit many") a save is not judged. It is taken out here, before
// anything else sees it: never stored, returned or logged.

// Saves by staff here hold the row from before Payload reads it. Payload writes whole rows back, and an invite or the nightly
// job may change a column staff cannot (`company`, `mainContactAccount`, `emptySince`) between the two.
const LOCKED = ['quote-requests', 'companies']
// `users` sends its own four fields instead: a staff row also changes at every sign-in (`judgeStaff`).
const JUDGED = [...Object.values(facts).map((c) => c.slug), 'media', 'users', ...LOCKED]

type Args = { data?: Record<string, unknown>; id?: string; limit?: number; sort?: string; where?: Where }
const judge: CollectionBeforeOperationHook = async ({ args, collection, operation, overrideAccess, req }) => {
  if (operation !== 'create' && operation !== 'update') return
  const { id, limit, sort, where } = args as Args
  const { openedVersion, ...data } = (args as Args).data ?? {}
  const given = { ...args, data } as never
  if (operation === 'create' || (openedVersion === undefined && !LOCKED.includes(collection.slug))) return given
  // Payload asks the access rule only after this hook. Who may not save must learn nothing here, and hold no lock.
  const may = overrideAccess || (await collection.access.update({ data, id, req }))
  if (!may) return given

  if (!id && !LOCKED.includes(collection.slug)) return given // "Edit many" on content
  const ids = id ? [id] : (await req.payload.find({ collection: collection.slug as 'companies', depth: 0, limit: limit ?? 0, overrideAccess, pagination: false, req, select: {}, sort, where })).docs.map((doc) => doc.id)
  const known = ids.filter(isUuid)
  if (!known.length) return given
  if (collection.slug === 'users') {
    // The rule for staff who are no Admin names the one row that is theirs.
    if (may !== true && req.user?.id !== id!.toLowerCase()) return given
    await judgeStaff(req, id!, openedVersion)
    req.context.openedStaff = openedVersion // `guardStaffChange` may have to end this transaction, and judges again
    return given
  }
  const table = collection.slug.replaceAll('-', '_')
  const tx = await requireTx(req)
  // NO KEY: the lock the save's own UPDATE takes. By id, so that two of these never wait for each other.
  const { rows } = await tx.execute<{ updated_at: string }>(
    sql`SELECT updated_at FROM ${sql.identifier(table)} WHERE id IN (${sql.join(known.map((one) => sql`${one}`), sql`, `)}) ORDER BY id FOR NO KEY UPDATE`,
  )
  if (!id || openedVersion === undefined || !rows.length) return given // a row that is not there: Payload answers
  // /admin opens the version marked latest, published or not, else the row. Read after the lock, in a statement of its own.
  const latest = collection.versions?.drafts
    ? (await tx.execute<{ at: string }>(sql`SELECT version_updated_at AS at FROM ${sql.identifier(`_${table}_v`)} WHERE parent_id = ${id} AND latest ORDER BY updated_at DESC LIMIT 1`)).rows[0]
    : undefined
  if (openedVersion !== iso(latest?.at ?? rows[0].updated_at)) throw changed()
  return given
}

// After the hooks of the global itself, which ask the access rule and lock the table.
const judgeGlobal: GlobalBeforeOperationHook = async ({ args, global, operation, req }) => {
  if (operation !== 'update') return
  const { openedVersion, ...data } = (args.data ?? {}) as Record<string, unknown>
  if (openedVersion !== undefined) {
    const { rows } = await (await requireTx(req)).execute<{ updated_at: string }>(sql`SELECT updated_at FROM ${sql.identifier(global.slug.replaceAll('-', '_'))}`)
    if (openedVersion !== (iso(rows[0]?.updated_at) ?? 'none')) throw changed()
  }
  return { ...args, data }
}

const OPENED = '/components/OpenedVersion#OpenedVersion'
const KEEP = '/components/KeepUnsaved#KeepUnsaved'

// On the finished config: the check on every judged collection and on the globals, and its half in the browser. `users` brings
// that half with its fields (`OnStaffPage`).
export const judgeSaves = (config: SanitizedConfig) => {
  for (const { admin, hooks, slug } of config.collections) {
    const judged = JUDGED.includes(slug)
    if (judged) hooks.beforeOperation = [...(hooks.beforeOperation ?? []), judge]
    const { components } = admin
    const edit = { ...components?.edit, beforeDocumentControls: slug === 'users' ? [] : judged ? [OPENED, KEEP] : [KEEP], ...(judged && { Status: '/components/OpenedVersion#Status', UnpublishButton: '/components/OpenedVersion#Unpublish' }) }
    admin.components = { ...components, edit }
  }
  for (const { admin, hooks } of config.globals) {
    hooks.beforeOperation = [...(hooks.beforeOperation ?? []), judgeGlobal]
    const { components } = admin
    admin.components = { ...components, elements: { ...components?.elements, beforeDocumentControls: [OPENED, KEEP] } } as typeof components
  }
}
