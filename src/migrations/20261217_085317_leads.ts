import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_quote_requests_status" AS ENUM('new', 'contacted', 'won', 'lost');
  CREATE TYPE "public"."enum_quote_requests_pillar" AS ENUM('1', '2', '3', '4', '5');
  CREATE TYPE "public"."enum_signups_pillar" AS ENUM('1', '2', '3', '4', '5');
  ALTER TYPE "public"."enum_payload_jobs_log_task_slug" ADD VALUE 'delete-old-leads';
  ALTER TYPE "public"."enum_payload_jobs_task_slug" ADD VALUE 'delete-old-leads';
  CREATE TABLE "quote_requests" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"company_name" varchar NOT NULL,
  	"contact_name" varchar NOT NULL,
  	"email" varchar NOT NULL,
  	"team_size" numeric,
  	"topic" varchar NOT NULL,
  	"topic_other" varchar,
  	"message" varchar,
  	"status" "enum_quote_requests_status" DEFAULT 'new' NOT NULL,
  	"acted_on" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"pillar" "enum_quote_requests_pillar" DEFAULT '4' NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "signups" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"email" varchar NOT NULL,
  	"pillar" "enum_signups_pillar" NOT NULL,
  	"is_adult" boolean DEFAULT false NOT NULL,
  	"marketing_consent" boolean DEFAULT false NOT NULL,
  	"confirmed_at" timestamp(3) with time zone,
  	"unsubscribe_token_hash" varchar NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "site_settings_training_topics" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"label" varchar NOT NULL
  );
  
  CREATE TABLE "_site_settings_v_version_training_topics" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"label" varchar NOT NULL,
  	"_uuid" varchar
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "quote_requests_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "signups_id" uuid;
  ALTER TABLE "site_settings_training_topics" ADD CONSTRAINT "site_settings_training_topics_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."site_settings"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_site_settings_v_version_training_topics" ADD CONSTRAINT "_site_settings_v_version_training_topics_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_site_settings_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "quote_requests_email_idx" ON "quote_requests" USING btree ("email");
  CREATE INDEX "quote_requests_created_at_idx" ON "quote_requests" USING btree ("created_at");
  CREATE INDEX "quote_requests_pillar_idx" ON "quote_requests" USING btree ("pillar");
  CREATE INDEX "quote_requests_updated_at_idx" ON "quote_requests" USING btree ("updated_at");
  CREATE INDEX "quote_requests_status_created_at_idx" ON "quote_requests" USING btree ("status","created_at");
  CREATE INDEX "signups_pillar_idx" ON "signups" USING btree ("pillar");
  CREATE UNIQUE INDEX "signups_unsubscribe_token_hash_idx" ON "signups" USING btree ("unsubscribe_token_hash");
  CREATE INDEX "signups_updated_at_idx" ON "signups" USING btree ("updated_at");
  CREATE INDEX "signups_created_at_idx" ON "signups" USING btree ("created_at");
  CREATE UNIQUE INDEX "signups_email_pillar_idx" ON "signups" USING btree ("email","pillar");
  CREATE INDEX "site_settings_training_topics_order_idx" ON "site_settings_training_topics" USING btree ("_order");
  CREATE INDEX "site_settings_training_topics_parent_id_idx" ON "site_settings_training_topics" USING btree ("_parent_id");
  CREATE INDEX "_site_settings_v_version_training_topics_order_idx" ON "_site_settings_v_version_training_topics" USING btree ("_order");
  CREATE INDEX "_site_settings_v_version_training_topics_parent_id_idx" ON "_site_settings_v_version_training_topics" USING btree ("_parent_id");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_quote_requests_fk" FOREIGN KEY ("quote_requests_id") REFERENCES "public"."quote_requests"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_signups_fk" FOREIGN KEY ("signups_id") REFERENCES "public"."signups"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_quote_requests_id_idx" ON "payload_locked_documents_rels" USING btree ("quote_requests_id");
  CREATE INDEX "payload_locked_documents_rels_signups_id_idx" ON "payload_locked_documents_rels" USING btree ("signups_id");`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  // Hand edit: DROP TABLE ... CASCADE already removes those two constraints, and a finished or queued job of the new
  // kind would stop the enum below from shrinking back.
  await db.execute(sql`
   DELETE FROM "payload_jobs_log" WHERE "task_slug" = 'delete-old-leads';
  DELETE FROM "payload_jobs" WHERE "task_slug" = 'delete-old-leads';
   ALTER TABLE "quote_requests" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "signups" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "site_settings_training_topics" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_site_settings_v_version_training_topics" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "quote_requests" CASCADE;
  DROP TABLE "signups" CASCADE;
  DROP TABLE "site_settings_training_topics" CASCADE;
  DROP TABLE "_site_settings_v_version_training_topics" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_quote_requests_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_signups_fk";
  
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_log_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_log_task_slug" AS ENUM('inline', 'clear-old-logs', 'unconfirmed-accounts', 'overdue-facts-email');
  ALTER TABLE "payload_jobs_log" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_log_task_slug" USING "task_slug"::"public"."enum_payload_jobs_log_task_slug";
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE text;
  DROP TYPE "public"."enum_payload_jobs_task_slug";
  CREATE TYPE "public"."enum_payload_jobs_task_slug" AS ENUM('inline', 'clear-old-logs', 'unconfirmed-accounts', 'overdue-facts-email');
  ALTER TABLE "payload_jobs" ALTER COLUMN "task_slug" SET DATA TYPE "public"."enum_payload_jobs_task_slug" USING "task_slug"::"public"."enum_payload_jobs_task_slug";
  DROP INDEX "payload_locked_documents_rels_quote_requests_id_idx";
  DROP INDEX "payload_locked_documents_rels_signups_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "quote_requests_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "signups_id";
  DROP TYPE "public"."enum_quote_requests_status";
  DROP TYPE "public"."enum_quote_requests_pillar";
  DROP TYPE "public"."enum_signups_pillar";`)
}
