import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { check, uniqueIndex } from '@payloadcms/db-postgres/drizzle/pg-core'
import { APIError, type CollectionBeforeDeleteHook, type CollectionConfig, type Field } from 'payload'
import { accountId, denyAll } from '../access'
import { post, signedInStudent } from '../accounts/endpoints'
import { requireTx } from '../db/tables'

const KINDS = { course: 'courses', scholarship: 'scholarships' } as const
type Kind = keyof typeof KINDS
export const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// The body names one course or one scholarship, never both.
const target = (body: Record<string, unknown>): { kind: Kind; id: string } => {
  const named = (Object.keys(KINDS) as Kind[]).filter((kind) => body[kind] !== undefined)
  const id = body[named[0]]
  if (named.length !== 1 || typeof id !== 'string' || !UUID.test(id)) throw new APIError('Send the id of one course or one scholarship.', 400)
  return { kind: named[0], id }
}
const column = (kind: Kind) => sql.identifier(`${kind}_id`)

const save = post('/save', async (req, body) => {
  const student = signedInStudent(req)
  const { kind, id } = target(body)
  // Read as a visitor: only what the public can see can be saved, and a hidden one answers like a missing one.
  const { docs } = await req.payload.find({ collection: KINDS[kind], where: { id: { equals: id } }, overrideAccess: false, depth: 0, limit: 1 })
  if (!docs.length) throw new APIError('Not found.', 404)
  // Saving twice is fine: the unique index keeps one row. So nobody can hold more rows than there are courses.
  await req.payload.db.drizzle.execute(
    sql`INSERT INTO saved_items (account_id, ${column(kind)}) VALUES (${student.id}, ${id}) ON CONFLICT DO NOTHING`,
  )
  return Response.json({ message: 'Saved.' })
})

const unsave = post('/unsave', async (req, body) => {
  const student = signedInStudent(req)
  const { kind, id } = target(body)
  await req.payload.db.drizzle.execute(sql`DELETE FROM saved_items WHERE account_id = ${student.id} AND ${column(kind)} = ${id}`)
  return Response.json({ message: 'Removed.' })
})

// Deleting a scholarship would only blank the link (doc 07 G4) and leave an empty row behind. Courses are never deleted.
export const dropSaves: CollectionBeforeDeleteHook = async ({ id, req }) => {
  const tx = await requireTx(req)
  await tx.execute(sql`DELETE FROM saved_items WHERE scholarship_id = ${id}`)
}

// Rules Payload config cannot express (doc 07 4.4). They land in the migration.
export const savedItemChecks: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.saved_items,
    extraConfig: (t) => ({
      one: check('saved_items_one_target_check', sql`num_nonnulls(${t.course}, ${t.scholarship}) <= 1`),
      course: uniqueIndex('saved_items_account_course_idx').on(t.account, t.course).where(sql`${t.course} IS NOT NULL`),
      scholarship: uniqueIndex('saved_items_account_scholarship_idx').on(t.account, t.scholarship).where(sql`${t.scholarship} IS NOT NULL`),
    }),
  })
  return schema
}

// Not `required`: Payload blanks links on delete, which a NOT NULL column would refuse (G4).
const link = (name: string, relationTo: 'accounts' | 'courses' | 'scholarships', more: object = {}) =>
  ({ name, type: 'relationship', relationTo, ...more }) as Field

// Courses and scholarships a student saved (doc 07 4.4). Written only by the two endpoints (G12). A saved course that
// has left the site comes back as its bare id, because the student may not read it: show "no longer offered".
export const SavedItems: CollectionConfig = {
  slug: 'saved-items',
  admin: { hidden: true },
  access: {
    create: denyAll,
    read: ({ req }) => {
      const id = accountId(req.user)
      return id ? { account: { equals: id } } : false
    },
    update: denyAll,
    delete: denyAll,
    readVersions: denyAll,
    unlock: denyAll,
  },
  endpoints: [save, unsave],
  fields: [link('account', 'accounts', { maxDepth: 0 }), link('course', 'courses'), link('scholarship', 'scholarships')],
}
