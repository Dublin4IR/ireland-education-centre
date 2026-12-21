import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'delete-old-papers' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'delete-old-cases' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'unused-accounts' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'empty-companies' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'delete-old-papers' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'delete-old-cases' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'unused-accounts' BEFORE 'scan-check';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'empty-companies' BEFORE 'scan-check';
  CREATE TABLE "stopped_runs" (
  	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "stopped_runs_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  	"job" varchar NOT NULL,
  	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
  	"counts" jsonb NOT NULL,
  	"total" integer NOT NULL,
  	"confirmed_by" uuid,
  	"confirmed_at" timestamp (3) with time zone,
  	CONSTRAINT "stopped_runs_confirmed_check" CHECK (("stopped_runs"."confirmed_at" IS NULL) = ("stopped_runs"."confirmed_by" IS NULL))
  );
  
  ALTER TABLE "accounts" ADD COLUMN "dormant_delete_after" timestamp(3) with time zone;
  ALTER TABLE "companies" ADD COLUMN "empty_since" timestamp(3) with time zone;
  ALTER TABLE "retention_settings" ADD COLUMN "empty_company_months" numeric DEFAULT 12 NOT NULL;
  ALTER TABLE "_retention_settings_v" ADD COLUMN "version_empty_company_months" numeric DEFAULT 12 NOT NULL;
  CREATE UNIQUE INDEX "stopped_runs_waiting_idx" ON "stopped_runs" USING btree ("job") WHERE "stopped_runs"."confirmed_at" IS NULL;`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DELETE FROM "payload_jobs_log" WHERE "task_slug" IN ('delete-old-papers', 'delete-old-cases', 'unused-accounts', 'empty-companies'); -- else the old job types refuse them
  DELETE FROM "payload_jobs" WHERE "task_slug" IN ('delete-old-papers', 'delete-old-cases', 'unused-accounts', 'empty-companies');
  DROP TABLE "stopped_runs" CASCADE;
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'clear-old-logs', 'unconfirmed-accounts', 'overdue-facts-email', 'delete-old-leads', 'scan-check', 'orphan-files');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'clear-old-logs', 'unconfirmed-accounts', 'overdue-facts-email', 'delete-old-leads', 'scan-check', 'orphan-files');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  ALTER TABLE "accounts" DROP COLUMN "dormant_delete_after";
  ALTER TABLE "companies" DROP COLUMN "empty_since";
  ALTER TABLE "retention_settings" DROP COLUMN "empty_company_months";
  ALTER TABLE "_retention_settings_v" DROP COLUMN "version_empty_company_months";`)
}
