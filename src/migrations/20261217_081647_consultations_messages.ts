import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "consultation_slots" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"adviser_id" uuid,
  	"starts_at" timestamp(3) with time zone NOT NULL,
  	"length_minutes" numeric DEFAULT 30 NOT NULL,
  	"meet_link" varchar NOT NULL,
  	"booked_by_id" uuid,
  	"booked_by_staff_id" uuid,
  	"booked_at" timestamp(3) with time zone,
  	"cancelled_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "messages" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"student_id" uuid,
  	"sender_user_id" uuid,
  	"sender_account_id" uuid,
  	"body" varchar NOT NULL,
  	"read_at" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "messages_one_sender_check" CHECK (num_nonnulls("messages"."sender_user_id", "messages"."sender_account_id") <= 1)
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "consultation_slots_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "messages_id" uuid;
  ALTER TABLE "consultation_slots" ADD CONSTRAINT "consultation_slots_adviser_id_users_id_fk" FOREIGN KEY ("adviser_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "consultation_slots" ADD CONSTRAINT "consultation_slots_booked_by_id_accounts_id_fk" FOREIGN KEY ("booked_by_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "consultation_slots" ADD CONSTRAINT "consultation_slots_booked_by_staff_id_users_id_fk" FOREIGN KEY ("booked_by_staff_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "messages" ADD CONSTRAINT "messages_student_id_accounts_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_user_id_users_id_fk" FOREIGN KEY ("sender_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "messages" ADD CONSTRAINT "messages_sender_account_id_accounts_id_fk" FOREIGN KEY ("sender_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "consultation_slots_adviser_idx" ON "consultation_slots" USING btree ("adviser_id");
  CREATE INDEX "consultation_slots_starts_at_idx" ON "consultation_slots" USING btree ("starts_at");
  CREATE INDEX "consultation_slots_booked_by_idx" ON "consultation_slots" USING btree ("booked_by_id");
  CREATE INDEX "consultation_slots_booked_by_staff_idx" ON "consultation_slots" USING btree ("booked_by_staff_id");
  CREATE INDEX "consultation_slots_updated_at_idx" ON "consultation_slots" USING btree ("updated_at");
  CREATE INDEX "consultation_slots_created_at_idx" ON "consultation_slots" USING btree ("created_at");
  CREATE UNIQUE INDEX "consultation_slots_adviser_start_idx" ON "consultation_slots" USING btree ("adviser_id","starts_at") WHERE "consultation_slots"."cancelled_at" IS NULL;
  CREATE INDEX "messages_student_idx" ON "messages" USING btree ("student_id");
  CREATE INDEX "messages_sender_user_idx" ON "messages" USING btree ("sender_user_id");
  CREATE INDEX "messages_sender_account_idx" ON "messages" USING btree ("sender_account_id");
  CREATE INDEX "messages_updated_at_idx" ON "messages" USING btree ("updated_at");
  CREATE INDEX "messages_created_at_idx" ON "messages" USING btree ("created_at");
  CREATE INDEX "student_createdAt_idx" ON "messages" USING btree ("student_id","created_at");
  CREATE INDEX "messages_waiting_idx" ON "messages" USING btree ("student_id") WHERE "messages"."read_at" IS NULL AND "messages"."sender_account_id" IS NOT NULL;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_consultation_slots_fk" FOREIGN KEY ("consultation_slots_id") REFERENCES "public"."consultation_slots"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_messages_fk" FOREIGN KEY ("messages_id") REFERENCES "public"."messages"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_consultation_slots_id_idx" ON "payload_locked_documents_rels" USING btree ("consultation_slots_id");
  CREATE INDEX "payload_locked_documents_rels_messages_id_idx" ON "payload_locked_documents_rels" USING btree ("messages_id");`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "consultation_slots" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "messages" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "consultation_slots" CASCADE;
  DROP TABLE "messages" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_consultation_slots_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_messages_fk";
  
  DROP INDEX "payload_locked_documents_rels_consultation_slots_id_idx";
  DROP INDEX "payload_locked_documents_rels_messages_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "consultation_slots_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "messages_id";`)
}
