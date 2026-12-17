import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { sql } from '@payloadcms/db-postgres'
import { bigint, customType, date, index, integer, pgTable, primaryKey, uuid, varchar } from '@payloadcms/db-postgres/drizzle/pg-core'

// Doc 07 4.7: one row per link, page and day (C4). No cookie, no address, no person. Kept for ever.
const clickDaily = pgTable(
  'click_daily',
  {
    shortLinkId: uuid('short_link_id').notNull(),
    pagePath: varchar('page_path').notNull(),
    day: date('day').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.shortLinkId, t.pagePath, t.day] })],
)

// The public site's version number: one row, raised by the database at commit for any change to a public fact (src/db/siteVersion.ts).
const siteVersion = pgTable('site_version', {
  id: integer('id').primaryKey().default(1),
  n: bigint('n', { mode: 'number' }).notNull().default(0),
})

// Doc 07 4.8 and D-180: a stored full-text column per searchable table. Nothing to keep in step: the database
// rewrites it whenever the row changes. Payload cannot query it, so search.ts does (and checks visibility itself).
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' })
const english = (...columns: string[]) => sql.raw(`to_tsvector('english', ${columns.map((c) => `coalesce(${c}, '')`).join(` || ' ' || `)})`)
export const SEARCHED = {
  partners: ['name'],
  courses: ['title', 'subject'],
  scholarships: ['title', 'amount_text', 'who_can_apply'],
  guide_pages: ['title'],
} as const

export const publicTables: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  Object.assign(schema.tables, { click_daily: clickDaily, site_version: siteVersion })
  for (const [name, columns] of Object.entries(SEARCHED)) {
    extendTable({
      table: schema.tables[name],
      columns: { search: tsvector('search').generatedAlwaysAs(english(...columns)) },
      // fastupdate off: no pending list, so the index works straight after a bulk load (research 19)
      extraConfig: (t) => ({ [`${name}_search_gin`]: index(`${name}_search_gin`).using('gin', t.search).with({ fastupdate: false }) }),
    })
  }
  return schema
}
