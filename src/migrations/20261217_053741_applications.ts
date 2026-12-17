import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { copyPersonDown, copyPersonUp, seedStatuses } from '../db/applications'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_applications_outcome" AS ENUM('offer', 'refused', 'withdrawn', 'enrolled', 'other');
  CREATE TABLE "applications" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"status" varchar NOT NULL,
  	"student_id" uuid,
  	"offering_id" uuid,
  	"student_name" varchar NOT NULL,
  	"student_email" varchar NOT NULL,
  	"partner_name" varchar NOT NULL,
  	"course_title" varchar NOT NULL,
  	"campus_name" varchar NOT NULL,
  	"intake_month" numeric NOT NULL,
  	"intake_year" numeric NOT NULL,
  	"answers" jsonb,
  	"submitted_at" timestamp(3) with time zone,
  	"closed_at" timestamp(3) with time zone,
  	"outcome" "enum_applications_outcome",
  	"papers_deleted_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "applications_outcome_check" CHECK (("applications"."closed_at" IS NULL) = ("applications"."outcome" IS NULL))
  );
  
  CREATE TABLE "application_events" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"application_id" uuid,
  	"from_status" varchar NOT NULL,
  	"to_status" varchar NOT NULL,
  	"by_user_id" uuid,
  	"by_account_id" uuid,
  	"note" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "application_events_one_actor_check" CHECK (num_nonnulls("application_events"."by_user_id", "application_events"."by_account_id") <= 1)
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "applications_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "application_events_id" uuid;
  ALTER TABLE "applications" ADD CONSTRAINT "applications_student_id_accounts_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "applications" ADD CONSTRAINT "applications_offering_id_offerings_id_fk" FOREIGN KEY ("offering_id") REFERENCES "public"."offerings"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "application_events" ADD CONSTRAINT "application_events_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "application_events" ADD CONSTRAINT "application_events_by_user_id_users_id_fk" FOREIGN KEY ("by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "application_events" ADD CONSTRAINT "application_events_by_account_id_accounts_id_fk" FOREIGN KEY ("by_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "applications_student_idx" ON "applications" USING btree ("student_id");
  CREATE INDEX "applications_offering_idx" ON "applications" USING btree ("offering_id");
  CREATE INDEX "applications_student_email_idx" ON "applications" USING btree ("student_email");
  CREATE INDEX "applications_closed_at_idx" ON "applications" USING btree ("closed_at");
  CREATE INDEX "applications_created_at_idx" ON "applications" USING btree ("created_at");
  CREATE INDEX "applications_updated_at_idx" ON "applications" USING btree ("updated_at");
  CREATE INDEX "student_closedAt_idx" ON "applications" USING btree ("student_id","closed_at");
  CREATE UNIQUE INDEX "applications_one_open_idx" ON "applications" USING btree ("student_id","offering_id") WHERE "applications"."closed_at" IS NULL;
  CREATE INDEX "application_events_application_idx" ON "application_events" USING btree ("application_id");
  CREATE INDEX "application_events_by_user_idx" ON "application_events" USING btree ("by_user_id");
  CREATE INDEX "application_events_by_account_idx" ON "application_events" USING btree ("by_account_id");
  CREATE INDEX "application_events_updated_at_idx" ON "application_events" USING btree ("updated_at");
  CREATE INDEX "application_events_created_at_idx" ON "application_events" USING btree ("created_at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_applications_fk" FOREIGN KEY ("applications_id") REFERENCES "public"."applications"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_application_events_fk" FOREIGN KEY ("application_events_id") REFERENCES "public"."application_events"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_applications_id_idx" ON "payload_locked_documents_rels" USING btree ("applications_id");
  CREATE INDEX "payload_locked_documents_rels_application_events_id_idx" ON "payload_locked_documents_rels" USING btree ("application_events_id");`)
  await db.execute(seedStatuses)
  await db.execute(copyPersonUp)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // The statuses stay in the site settings: Admin may have renamed them, and `up` adds only what is missing.
  await db.execute(copyPersonDown)
  await db.execute(sql`
   ALTER TABLE "applications" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "application_events" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "applications" CASCADE;
  DROP TABLE "application_events" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_applications_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_application_events_fk";
  
  DROP INDEX "payload_locked_documents_rels_applications_id_idx";
  DROP INDEX "payload_locked_documents_rels_application_events_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "applications_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "application_events_id";
  DROP TYPE "public"."enum_applications_outcome";`)
}
