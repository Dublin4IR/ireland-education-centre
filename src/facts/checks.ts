import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { sql } from '@payloadcms/db-postgres'
import { check } from '@payloadcms/db-postgres/drizzle/pg-core'

// Rules Payload config cannot express (doc 07 G8). They land in the migration.
export const factChecks: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.offerings,
    extraConfig: (t) => ({
      intakeMonth: check('offerings_intake_month_check', sql`${t.intakeMonth} BETWEEN 1 AND 12`),
      intakeYear: check('offerings_intake_year_check', sql`${t.intakeYear} BETWEEN 2026 AND 2100`),
    }),
  })
  return schema
}
