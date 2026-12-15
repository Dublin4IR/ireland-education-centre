import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "saved_items" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"account_id" uuid,
  	"course_id" uuid,
  	"scholarship_id" uuid,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "saved_items_one_target_check" CHECK (num_nonnulls("saved_items"."course_id", "saved_items"."scholarship_id") <= 1)
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "saved_items_id" uuid;
  ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "saved_items" ADD CONSTRAINT "saved_items_scholarship_id_scholarships_id_fk" FOREIGN KEY ("scholarship_id") REFERENCES "public"."scholarships"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "saved_items_account_idx" ON "saved_items" USING btree ("account_id");
  CREATE INDEX "saved_items_course_idx" ON "saved_items" USING btree ("course_id");
  CREATE INDEX "saved_items_scholarship_idx" ON "saved_items" USING btree ("scholarship_id");
  CREATE INDEX "saved_items_updated_at_idx" ON "saved_items" USING btree ("updated_at");
  CREATE INDEX "saved_items_created_at_idx" ON "saved_items" USING btree ("created_at");
  CREATE UNIQUE INDEX "saved_items_account_course_idx" ON "saved_items" USING btree ("account_id","course_id") WHERE "saved_items"."course_id" IS NOT NULL;
  CREATE UNIQUE INDEX "saved_items_account_scholarship_idx" ON "saved_items" USING btree ("account_id","scholarship_id") WHERE "saved_items"."scholarship_id" IS NOT NULL;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_saved_items_fk" FOREIGN KEY ("saved_items_id") REFERENCES "public"."saved_items"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_saved_items_id_idx" ON "payload_locked_documents_rels" USING btree ("saved_items_id");`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "saved_items" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "saved_items" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_saved_items_fk";
  
  DROP INDEX "payload_locked_documents_rels_saved_items_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "saved_items_id";`)
}
