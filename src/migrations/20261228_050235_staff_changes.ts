import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "totp_reset_log" ADD COLUMN "action" varchar DEFAULT 'code' NOT NULL;
  ALTER TABLE "totp_reset_log" ADD CONSTRAINT "totp_reset_log_action_check" CHECK ("totp_reset_log"."action" IN ('code', 'password', 'email'));`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "totp_reset_log" DROP CONSTRAINT "totp_reset_log_action_check";
  ALTER TABLE "totp_reset_log" DROP COLUMN "action";`)
}
