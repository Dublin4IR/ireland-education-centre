import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'
import { staffGuardDown, staffGuardUp } from '../db/staffGuard'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_site_settings_pillars_pillar" AS ENUM('1', '2', '3', '4', '5');
  CREATE TYPE "public"."enum_status_default_outcome" AS ENUM('offer', 'refused', 'withdrawn', 'enrolled', 'other');
  CREATE TYPE "public"."enum__site_settings_v_version_pillars_pillar" AS ENUM('1', '2', '3', '4', '5');
  CREATE TABLE "site_settings_pillars" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"pillar" "enum_site_settings_pillars_pillar" NOT NULL,
  	"brand_name" varchar NOT NULL
  );
  
  CREATE TABLE "site_settings_application_statuses" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"key" varchar NOT NULL,
  	"label" varchar NOT NULL,
  	"is_closing" boolean DEFAULT false NOT NULL,
  	"default_outcome" "enum_status_default_outcome"
  );
  
  CREATE TABLE "site_settings" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"company_name" varchar,
  	"legal_form" varchar,
  	"company_number" varchar,
  	"registered_office" varchar,
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  
  CREATE TABLE "_site_settings_v_version_pillars" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"pillar" "enum__site_settings_v_version_pillars_pillar" NOT NULL,
  	"brand_name" varchar NOT NULL,
  	"_uuid" varchar
  );
  
  CREATE TABLE "_site_settings_v_version_application_statuses" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"key" varchar NOT NULL,
  	"label" varchar NOT NULL,
  	"is_closing" boolean DEFAULT false NOT NULL,
  	"default_outcome" "enum_status_default_outcome",
  	"_uuid" varchar
  );
  
  CREATE TABLE "_site_settings_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"version_company_name" varchar,
  	"version_legal_form" varchar,
  	"version_company_number" varchar,
  	"version_registered_office" varchar,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "retention_settings" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"tier1_months" numeric DEFAULT 12 NOT NULL,
  	"tier2_months" numeric DEFAULT 72 NOT NULL,
  	"leads_months" numeric DEFAULT 12 NOT NULL,
  	"unconfirmed_account_days" numeric DEFAULT 30 NOT NULL,
  	"signin_log_months" numeric DEFAULT 12 NOT NULL,
  	"dormant_account_months" numeric DEFAULT 24 NOT NULL,
  	"dormant_warning_days" numeric DEFAULT 30 NOT NULL,
  	"updated_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone
  );
  
  CREATE TABLE "_retention_settings_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"version_tier1_months" numeric DEFAULT 12 NOT NULL,
  	"version_tier2_months" numeric DEFAULT 72 NOT NULL,
  	"version_leads_months" numeric DEFAULT 12 NOT NULL,
  	"version_unconfirmed_account_days" numeric DEFAULT 30 NOT NULL,
  	"version_signin_log_months" numeric DEFAULT 12 NOT NULL,
  	"version_dormant_account_months" numeric DEFAULT 24 NOT NULL,
  	"version_dormant_warning_days" numeric DEFAULT 30 NOT NULL,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "signin_log" (
  	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "signin_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  	"user_id" uuid,
  	"account_id" uuid,
  	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
  	"success" boolean NOT NULL
  );
  
  CREATE TABLE "totp_reset_log" (
  	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "totp_reset_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  	"user_id" uuid NOT NULL,
  	"reset_by" uuid NOT NULL,
  	"at" timestamp (3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "users" ADD COLUMN "deactivated_at" timestamp(3) with time zone;
  ALTER TABLE "site_settings_pillars" ADD CONSTRAINT "site_settings_pillars_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."site_settings"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "site_settings_application_statuses" ADD CONSTRAINT "site_settings_application_statuses_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."site_settings"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_site_settings_v_version_pillars" ADD CONSTRAINT "_site_settings_v_version_pillars_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_site_settings_v"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "_site_settings_v_version_application_statuses" ADD CONSTRAINT "_site_settings_v_version_application_statuses_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."_site_settings_v"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "site_settings_pillars_order_idx" ON "site_settings_pillars" USING btree ("_order");
  CREATE INDEX "site_settings_pillars_parent_id_idx" ON "site_settings_pillars" USING btree ("_parent_id");
  CREATE INDEX "site_settings_application_statuses_order_idx" ON "site_settings_application_statuses" USING btree ("_order");
  CREATE INDEX "site_settings_application_statuses_parent_id_idx" ON "site_settings_application_statuses" USING btree ("_parent_id");
  CREATE INDEX "_site_settings_v_version_pillars_order_idx" ON "_site_settings_v_version_pillars" USING btree ("_order");
  CREATE INDEX "_site_settings_v_version_pillars_parent_id_idx" ON "_site_settings_v_version_pillars" USING btree ("_parent_id");
  CREATE INDEX "_site_settings_v_version_application_statuses_order_idx" ON "_site_settings_v_version_application_statuses" USING btree ("_order");
  CREATE INDEX "_site_settings_v_version_application_statuses_parent_id_idx" ON "_site_settings_v_version_application_statuses" USING btree ("_parent_id");
  CREATE INDEX "_site_settings_v_created_at_idx" ON "_site_settings_v" USING btree ("created_at");
  CREATE INDEX "_site_settings_v_updated_at_idx" ON "_site_settings_v" USING btree ("updated_at");
  CREATE INDEX "_retention_settings_v_created_at_idx" ON "_retention_settings_v" USING btree ("created_at");
  CREATE INDEX "_retention_settings_v_updated_at_idx" ON "_retention_settings_v" USING btree ("updated_at");
  CREATE INDEX "signin_log_user_id_at_idx" ON "signin_log" USING btree ("user_id","at");
  CREATE INDEX "signin_log_account_id_at_idx" ON "signin_log" USING btree ("account_id","at");`)
  await db.execute(staffGuardUp)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(staffGuardDown)
  await db.execute(sql`
   DROP TABLE "site_settings_pillars" CASCADE;
  DROP TABLE "site_settings_application_statuses" CASCADE;
  DROP TABLE "site_settings" CASCADE;
  DROP TABLE "_site_settings_v_version_pillars" CASCADE;
  DROP TABLE "_site_settings_v_version_application_statuses" CASCADE;
  DROP TABLE "_site_settings_v" CASCADE;
  DROP TABLE "retention_settings" CASCADE;
  DROP TABLE "_retention_settings_v" CASCADE;
  DROP TABLE "signin_log" CASCADE;
  DROP TABLE "totp_reset_log" CASCADE;
  ALTER TABLE "users" DROP COLUMN "deactivated_at";
  DROP TYPE "public"."enum_site_settings_pillars_pillar";
  DROP TYPE "public"."enum_status_default_outcome";
  DROP TYPE "public"."enum__site_settings_v_version_pillars_pillar";`)
}
