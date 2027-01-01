import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "company_members" ADD COLUMN "invite_failed_at" timestamp(3) with time zone;
  ALTER TABLE "applications" ADD CONSTRAINT "applications_sent_check" CHECK (("applications"."submitted_at" IS NULL) = ("applications"."status" = 'started'));
  ALTER TABLE "applications" ADD CONSTRAINT "applications_closed_sent_check" CHECK ("applications"."closed_at" IS NULL OR "applications"."submitted_at" IS NOT NULL);
  ALTER TABLE "applications" ADD CONSTRAINT "applications_papers_closed_check" CHECK ("applications"."papers_deleted_at" IS NULL OR "applications"."closed_at" IS NOT NULL);
  ALTER TABLE "consultation_slots" ADD CONSTRAINT "consultation_slots_booked_for_check" CHECK ("consultation_slots"."booked_by_staff_id" IS NULL OR "consultation_slots"."booked_by_id" IS NOT NULL);
  ALTER TABLE "company_members" ADD CONSTRAINT "company_members_one_check" CHECK (num_nonnulls("company_members"."account_id", "company_members"."invite_email") = 1);`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "applications" DROP CONSTRAINT "applications_sent_check";
  ALTER TABLE "applications" DROP CONSTRAINT "applications_closed_sent_check";
  ALTER TABLE "applications" DROP CONSTRAINT "applications_papers_closed_check";
  ALTER TABLE "consultation_slots" DROP CONSTRAINT "consultation_slots_booked_for_check";
  ALTER TABLE "company_members" DROP CONSTRAINT "company_members_one_check";
  ALTER TABLE "company_members" DROP COLUMN "invite_failed_at";`)
}
