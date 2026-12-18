import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_student_documents_doc_type" AS ENUM('passport_photo_page', 'transcript_or_certificate', 'english_test', 'cv', 'personal_statement', 'reference', 'enrolment_proof');
  CREATE TYPE "public"."enum_student_documents_scan_status" AS ENUM('pending', 'clean', 'infected', 'rejected');
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'orphan-files';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'orphan-files';
  CREATE TABLE "student_documents" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"application_id" uuid,
  	"doc_type" "enum_student_documents_doc_type" NOT NULL,
  	"original_name" varchar,
  	"student_id" uuid,
  	"scan_status" "enum_student_documents_scan_status" DEFAULT 'pending' NOT NULL,
  	"scanned_at" timestamp(3) with time zone,
  	"uploaded_by_user_id" uuid,
  	"uploaded_by_account_id" uuid,
  	"prefix" varchar DEFAULT 'docs',
  	"_objectkey" varchar,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"url" varchar,
  	"thumbnail_u_r_l" varchar,
  	"filename" varchar,
  	"mime_type" varchar,
  	"filesize" numeric,
  	"width" numeric,
  	"height" numeric,
  	CONSTRAINT "student_documents_one_uploader_check" CHECK (num_nonnulls("student_documents"."uploaded_by_user_id", "student_documents"."uploaded_by_account_id") <= 1)
  );
  
  CREATE TABLE "document_access_log" (
  	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "document_access_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  	"document_id" uuid NOT NULL,
  	"student_id" uuid,
  	"actor_user_id" uuid,
  	"actor_account_id" uuid,
  	"action" varchar NOT NULL,
  	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
  	CONSTRAINT "document_access_log_action_check" CHECK ("document_access_log"."action" IN ('view', 'upload', 'delete')),
  	CONSTRAINT "document_access_log_one_actor_check" CHECK (num_nonnulls("document_access_log"."actor_user_id", "document_access_log"."actor_account_id") <= 1)
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "student_documents_id" uuid;
  ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_application_id_applications_id_fk" FOREIGN KEY ("application_id") REFERENCES "public"."applications"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_student_id_accounts_id_fk" FOREIGN KEY ("student_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_uploaded_by_user_id_users_id_fk" FOREIGN KEY ("uploaded_by_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "student_documents" ADD CONSTRAINT "student_documents_uploaded_by_account_id_accounts_id_fk" FOREIGN KEY ("uploaded_by_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "student_documents_application_idx" ON "student_documents" USING btree ("application_id");
  CREATE INDEX "student_documents_student_idx" ON "student_documents" USING btree ("student_id");
  CREATE INDEX "student_documents_uploaded_by_user_idx" ON "student_documents" USING btree ("uploaded_by_user_id");
  CREATE INDEX "student_documents_uploaded_by_account_idx" ON "student_documents" USING btree ("uploaded_by_account_id");
  CREATE INDEX "student_documents_updated_at_idx" ON "student_documents" USING btree ("updated_at");
  CREATE INDEX "student_documents_created_at_idx" ON "student_documents" USING btree ("created_at");
  CREATE UNIQUE INDEX "student_documents_filename_idx" ON "student_documents" USING btree ("filename");
  CREATE INDEX "student_documents_pending_idx" ON "student_documents" USING btree ("created_at") WHERE "student_documents"."scan_status" = 'pending';
  CREATE INDEX "document_access_log_document_id_idx" ON "document_access_log" USING btree ("document_id");
  CREATE INDEX "document_access_log_at_idx" ON "document_access_log" USING btree ("at");
  CREATE INDEX "document_access_log_student_id_at_idx" ON "document_access_log" USING btree ("student_id","at");
  CREATE INDEX "document_access_log_actor_user_id_at_idx" ON "document_access_log" USING btree ("actor_user_id","at");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_student_documents_fk" FOREIGN KEY ("student_documents_id") REFERENCES "public"."student_documents"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_student_documents_id_idx" ON "payload_locked_documents_rels" USING btree ("student_documents_id");`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DELETE FROM "payload_jobs_log" WHERE "task_slug" IN ('scan-check', 'orphan-files'); -- else the old job types refuse them
  DELETE FROM "payload_jobs" WHERE "task_slug" IN ('scan-check', 'orphan-files');
  ALTER TABLE "student_documents" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "document_access_log" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "student_documents" CASCADE;
  DROP TABLE "document_access_log" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_student_documents_fk";
  
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'clear-old-logs', 'unconfirmed-accounts', 'overdue-facts-email', 'delete-old-leads');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'clear-old-logs', 'unconfirmed-accounts', 'overdue-facts-email', 'delete-old-leads');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  DROP INDEX IF EXISTS "payload_locked_documents_rels_student_documents_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "student_documents_id";
  DROP TYPE "public"."enum_student_documents_doc_type";
  DROP TYPE "public"."enum_student_documents_scan_status";`)
}
