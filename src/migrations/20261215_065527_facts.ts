import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_campuses_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__campuses_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_cost_figures_category" AS ENUM('rent', 'food', 'transport', 'utilities', 'phone', 'other');
  CREATE TYPE "public"."enum_cost_figures_period" AS ENUM('week', 'month', 'year');
  CREATE TYPE "public"."enum_cost_figures_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__cost_figures_v_version_category" AS ENUM('rent', 'food', 'transport', 'utilities', 'phone', 'other');
  CREATE TYPE "public"."enum__cost_figures_v_version_period" AS ENUM('week', 'month', 'year');
  CREATE TYPE "public"."enum__cost_figures_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_courses_level" AS ENUM('bachelor', 'master', 'diploma', 'short');
  CREATE TYPE "public"."enum_courses_mode" AS ENUM('full_time', 'part_time', 'online');
  CREATE TYPE "public"."enum_courses_visa_status" AS ENUM('on_list', 'not_on_list', 'adviser_checks');
  CREATE TYPE "public"."enum_courses_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__courses_v_version_level" AS ENUM('bachelor', 'master', 'diploma', 'short');
  CREATE TYPE "public"."enum__courses_v_version_mode" AS ENUM('full_time', 'part_time', 'online');
  CREATE TYPE "public"."enum__courses_v_version_visa_status" AS ENUM('on_list', 'not_on_list', 'adviser_checks');
  CREATE TYPE "public"."enum__courses_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_essentials_category" AS ENUM('accommodation', 'insurance', 'bank', 'sim', 'loans', 'money_transfer');
  CREATE TYPE "public"."enum_essentials_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__essentials_v_version_category" AS ENUM('accommodation', 'insurance', 'bank', 'sim', 'loans', 'money_transfer');
  CREATE TYPE "public"."enum__essentials_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_guide_pages_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__guide_pages_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_offerings_currency" AS ENUM('EUR');
  CREATE TYPE "public"."enum_offerings_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__offerings_v_version_currency" AS ENUM('EUR');
  CREATE TYPE "public"."enum__offerings_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_pages_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__pages_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_partners_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__partners_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_scholarships_giver" AS ENUM('government', 'partner');
  CREATE TYPE "public"."enum_scholarships_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__scholarships_v_version_giver" AS ENUM('government', 'partner');
  CREATE TYPE "public"."enum__scholarships_v_version_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum_short_links_kind" AS ENUM('partner_course', 'essentials', 'other', 'fineanswer');
  CREATE TYPE "public"."enum_short_links_pillar" AS ENUM('1', '2', '3', '4', '5');
  CREATE TYPE "public"."enum__short_links_v_version_kind" AS ENUM('partner_course', 'essentials', 'other', 'fineanswer');
  CREATE TYPE "public"."enum__short_links_v_version_pillar" AS ENUM('1', '2', '3', '4', '5');
  CREATE TYPE "public"."enum_visa_steps_status" AS ENUM('draft', 'published');
  CREATE TYPE "public"."enum__visa_steps_v_version_status" AS ENUM('draft', 'published');
  CREATE TABLE "campuses" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"partner_id" uuid,
  	"name" varchar,
  	"city" varchar,
  	"county" varchar,
  	"address" varchar,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_campuses_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_campuses_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_partner_id" uuid,
  	"version_name" varchar,
  	"version_city" varchar,
  	"version_county" varchar,
  	"version_address" varchar,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__campuses_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "cost_figures" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"area" varchar,
  	"category" "enum_cost_figures_category",
  	"amount_cents" numeric,
  	"period" "enum_cost_figures_period",
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 3,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_cost_figures_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_cost_figures_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_area" varchar,
  	"version_category" "enum__cost_figures_v_version_category",
  	"version_amount_cents" numeric,
  	"version_period" "enum__cost_figures_v_version_period",
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 3,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__cost_figures_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "courses" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"partner_id" uuid,
  	"title" varchar,
  	"slug" varchar,
  	"level" "enum_courses_level",
  	"subject" varchar,
  	"duration" varchar,
  	"mode" "enum_courses_mode",
  	"official_url" varchar,
  	"visa_status" "enum_courses_visa_status",
  	"visa_list_name" varchar,
  	"archived_at" timestamp(3) with time zone,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_courses_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_courses_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_partner_id" uuid,
  	"version_title" varchar,
  	"version_slug" varchar,
  	"version_level" "enum__courses_v_version_level",
  	"version_subject" varchar,
  	"version_duration" varchar,
  	"version_mode" "enum__courses_v_version_mode",
  	"version_official_url" varchar,
  	"version_visa_status" "enum__courses_v_version_visa_status",
  	"version_visa_list_name" varchar,
  	"version_archived_at" timestamp(3) with time zone,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__courses_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "essentials" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"category" "enum_essentials_category",
  	"provider" varchar,
  	"short_link_id" uuid,
  	"disclosure_text" varchar,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_essentials_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_essentials_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_category" "enum__essentials_v_version_category",
  	"version_provider" varchar,
  	"version_short_link_id" uuid,
  	"version_disclosure_text" varchar,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__essentials_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "guide_pages" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"title" varchar,
  	"slug" varchar,
  	"body" jsonb,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_guide_pages_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_guide_pages_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_title" varchar,
  	"version_slug" varchar,
  	"version_body" jsonb,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__guide_pages_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "offerings" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"course_id" uuid,
  	"campus_id" uuid,
  	"intake_month" numeric,
  	"intake_year" numeric,
  	"fee_non_eu_cents" numeric,
  	"fee_eu_cents" numeric,
  	"currency" "enum_offerings_currency" DEFAULT 'EUR',
  	"application_deadline" timestamp(3) with time zone,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_offerings_status" DEFAULT 'draft',
  	CONSTRAINT "offerings_intake_month_check" CHECK ("offerings"."intake_month" BETWEEN 1 AND 12),
  	CONSTRAINT "offerings_intake_year_check" CHECK ("offerings"."intake_year" BETWEEN 2026 AND 2100)
  );
  
  CREATE TABLE "_offerings_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_course_id" uuid,
  	"version_campus_id" uuid,
  	"version_intake_month" numeric,
  	"version_intake_year" numeric,
  	"version_fee_non_eu_cents" numeric,
  	"version_fee_eu_cents" numeric,
  	"version_currency" "enum__offerings_v_version_currency" DEFAULT 'EUR',
  	"version_application_deadline" timestamp(3) with time zone,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__offerings_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "pages" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"title" varchar,
  	"slug" varchar,
  	"body" jsonb,
  	"last_updated" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_pages_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_pages_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_title" varchar,
  	"version_slug" varchar,
  	"version_body" jsonb,
  	"version_last_updated" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__pages_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "partners" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"name" varchar,
  	"slug" varchar,
  	"logo_id" uuid,
  	"website" varchar,
  	"agreement_note" varchar,
  	"logo_permission_on" timestamp(3) with time zone,
  	"archived_at" timestamp(3) with time zone,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_partners_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_partners_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_name" varchar,
  	"version_slug" varchar,
  	"version_logo_id" uuid,
  	"version_website" varchar,
  	"version_agreement_note" varchar,
  	"version_logo_permission_on" timestamp(3) with time zone,
  	"version_archived_at" timestamp(3) with time zone,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__partners_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "scholarships" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"title" varchar,
  	"giver" "enum_scholarships_giver",
  	"partner_id" uuid,
  	"amount_text" varchar,
  	"who_can_apply" varchar,
  	"deadline" timestamp(3) with time zone,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_scholarships_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_scholarships_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_title" varchar,
  	"version_giver" "enum__scholarships_v_version_giver",
  	"version_partner_id" uuid,
  	"version_amount_text" varchar,
  	"version_who_can_apply" varchar,
  	"version_deadline" timestamp(3) with time zone,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__scholarships_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "short_links" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"slug" varchar NOT NULL,
  	"target_url" varchar NOT NULL,
  	"kind" "enum_short_links_kind",
  	"url_tag" varchar,
  	"pillar" "enum_short_links_pillar",
  	"course_id" uuid,
  	"partner_id" uuid,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "_short_links_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_slug" varchar NOT NULL,
  	"version_target_url" varchar NOT NULL,
  	"version_kind" "enum__short_links_v_version_kind",
  	"version_url_tag" varchar,
  	"version_pillar" "enum__short_links_v_version_pillar",
  	"version_course_id" uuid,
  	"version_partner_id" uuid,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "visa_steps" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"step_order" numeric,
  	"title" varchar,
  	"text" jsonb,
  	"official_url" varchar,
  	"source_url" varchar,
  	"checked_on" timestamp(3) with time zone,
  	"review_every_months" numeric DEFAULT 6,
  	"review_due" timestamp(3) with time zone,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"_status" "enum_visa_steps_status" DEFAULT 'draft'
  );
  
  CREATE TABLE "_visa_steps_v" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"parent_id" uuid,
  	"version_step_order" numeric,
  	"version_title" varchar,
  	"version_text" jsonb,
  	"version_official_url" varchar,
  	"version_source_url" varchar,
  	"version_checked_on" timestamp(3) with time zone,
  	"version_review_every_months" numeric DEFAULT 6,
  	"version_review_due" timestamp(3) with time zone,
  	"version_updated_at" timestamp(3) with time zone,
  	"version_created_at" timestamp(3) with time zone,
  	"version__status" "enum__visa_steps_v_version_status" DEFAULT 'draft',
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"latest" boolean
  );
  
  CREATE TABLE "media" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"alt" varchar NOT NULL,
  	"uploaded_by_id" uuid,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"url" varchar,
  	"thumbnail_u_r_l" varchar,
  	"filename" varchar,
  	"mime_type" varchar,
  	"filesize" numeric,
  	"width" numeric,
  	"height" numeric
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "campuses_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "cost_figures_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "courses_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "essentials_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "guide_pages_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "offerings_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "pages_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "partners_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "scholarships_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "short_links_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "visa_steps_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "media_id" uuid;
  ALTER TABLE "campuses" ADD CONSTRAINT "campuses_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_campuses_v" ADD CONSTRAINT "_campuses_v_parent_id_campuses_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."campuses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_campuses_v" ADD CONSTRAINT "_campuses_v_version_partner_id_partners_id_fk" FOREIGN KEY ("version_partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_cost_figures_v" ADD CONSTRAINT "_cost_figures_v_parent_id_cost_figures_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."cost_figures"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "courses" ADD CONSTRAINT "courses_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_courses_v" ADD CONSTRAINT "_courses_v_parent_id_courses_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."courses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_courses_v" ADD CONSTRAINT "_courses_v_version_partner_id_partners_id_fk" FOREIGN KEY ("version_partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "essentials" ADD CONSTRAINT "essentials_short_link_id_short_links_id_fk" FOREIGN KEY ("short_link_id") REFERENCES "public"."short_links"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_essentials_v" ADD CONSTRAINT "_essentials_v_parent_id_essentials_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."essentials"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_essentials_v" ADD CONSTRAINT "_essentials_v_version_short_link_id_short_links_id_fk" FOREIGN KEY ("version_short_link_id") REFERENCES "public"."short_links"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_guide_pages_v" ADD CONSTRAINT "_guide_pages_v_parent_id_guide_pages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."guide_pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "offerings" ADD CONSTRAINT "offerings_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "offerings" ADD CONSTRAINT "offerings_campus_id_campuses_id_fk" FOREIGN KEY ("campus_id") REFERENCES "public"."campuses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_offerings_v" ADD CONSTRAINT "_offerings_v_parent_id_offerings_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."offerings"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_offerings_v" ADD CONSTRAINT "_offerings_v_version_course_id_courses_id_fk" FOREIGN KEY ("version_course_id") REFERENCES "public"."courses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_offerings_v" ADD CONSTRAINT "_offerings_v_version_campus_id_campuses_id_fk" FOREIGN KEY ("version_campus_id") REFERENCES "public"."campuses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_pages_v" ADD CONSTRAINT "_pages_v_parent_id_pages_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."pages"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "partners" ADD CONSTRAINT "partners_logo_id_media_id_fk" FOREIGN KEY ("logo_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_partners_v" ADD CONSTRAINT "_partners_v_parent_id_partners_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_partners_v" ADD CONSTRAINT "_partners_v_version_logo_id_media_id_fk" FOREIGN KEY ("version_logo_id") REFERENCES "public"."media"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "scholarships" ADD CONSTRAINT "scholarships_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_scholarships_v" ADD CONSTRAINT "_scholarships_v_parent_id_scholarships_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."scholarships"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_scholarships_v" ADD CONSTRAINT "_scholarships_v_version_partner_id_partners_id_fk" FOREIGN KEY ("version_partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "short_links" ADD CONSTRAINT "short_links_course_id_courses_id_fk" FOREIGN KEY ("course_id") REFERENCES "public"."courses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "short_links" ADD CONSTRAINT "short_links_partner_id_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_short_links_v" ADD CONSTRAINT "_short_links_v_parent_id_short_links_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."short_links"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_short_links_v" ADD CONSTRAINT "_short_links_v_version_course_id_courses_id_fk" FOREIGN KEY ("version_course_id") REFERENCES "public"."courses"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_short_links_v" ADD CONSTRAINT "_short_links_v_version_partner_id_partners_id_fk" FOREIGN KEY ("version_partner_id") REFERENCES "public"."partners"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "_visa_steps_v" ADD CONSTRAINT "_visa_steps_v_parent_id_visa_steps_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."visa_steps"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "media" ADD CONSTRAINT "media_uploaded_by_id_users_id_fk" FOREIGN KEY ("uploaded_by_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "campuses_partner_idx" ON "campuses" USING btree ("partner_id");
  CREATE INDEX "campuses_review_due_idx" ON "campuses" USING btree ("review_due");
  CREATE INDEX "campuses_updated_at_idx" ON "campuses" USING btree ("updated_at");
  CREATE INDEX "campuses_created_at_idx" ON "campuses" USING btree ("created_at");
  CREATE INDEX "campuses__status_idx" ON "campuses" USING btree ("_status");
  CREATE UNIQUE INDEX "partner_name_idx" ON "campuses" USING btree ("partner_id","name");
  CREATE INDEX "_campuses_v_parent_idx" ON "_campuses_v" USING btree ("parent_id");
  CREATE INDEX "_campuses_v_version_version_partner_idx" ON "_campuses_v" USING btree ("version_partner_id");
  CREATE INDEX "_campuses_v_version_version_review_due_idx" ON "_campuses_v" USING btree ("version_review_due");
  CREATE INDEX "_campuses_v_version_version_updated_at_idx" ON "_campuses_v" USING btree ("version_updated_at");
  CREATE INDEX "_campuses_v_version_version_created_at_idx" ON "_campuses_v" USING btree ("version_created_at");
  CREATE INDEX "_campuses_v_version_version__status_idx" ON "_campuses_v" USING btree ("version__status");
  CREATE INDEX "_campuses_v_created_at_idx" ON "_campuses_v" USING btree ("created_at");
  CREATE INDEX "_campuses_v_updated_at_idx" ON "_campuses_v" USING btree ("updated_at");
  CREATE INDEX "_campuses_v_latest_idx" ON "_campuses_v" USING btree ("latest");
  CREATE INDEX "version_partner_version_name_idx" ON "_campuses_v" USING btree ("version_partner_id","version_name");
  CREATE INDEX "cost_figures_review_due_idx" ON "cost_figures" USING btree ("review_due");
  CREATE INDEX "cost_figures_updated_at_idx" ON "cost_figures" USING btree ("updated_at");
  CREATE INDEX "cost_figures_created_at_idx" ON "cost_figures" USING btree ("created_at");
  CREATE INDEX "cost_figures__status_idx" ON "cost_figures" USING btree ("_status");
  CREATE INDEX "_cost_figures_v_parent_idx" ON "_cost_figures_v" USING btree ("parent_id");
  CREATE INDEX "_cost_figures_v_version_version_review_due_idx" ON "_cost_figures_v" USING btree ("version_review_due");
  CREATE INDEX "_cost_figures_v_version_version_updated_at_idx" ON "_cost_figures_v" USING btree ("version_updated_at");
  CREATE INDEX "_cost_figures_v_version_version_created_at_idx" ON "_cost_figures_v" USING btree ("version_created_at");
  CREATE INDEX "_cost_figures_v_version_version__status_idx" ON "_cost_figures_v" USING btree ("version__status");
  CREATE INDEX "_cost_figures_v_created_at_idx" ON "_cost_figures_v" USING btree ("created_at");
  CREATE INDEX "_cost_figures_v_updated_at_idx" ON "_cost_figures_v" USING btree ("updated_at");
  CREATE INDEX "_cost_figures_v_latest_idx" ON "_cost_figures_v" USING btree ("latest");
  CREATE INDEX "courses_partner_idx" ON "courses" USING btree ("partner_id");
  CREATE INDEX "courses_subject_idx" ON "courses" USING btree ("subject");
  CREATE INDEX "courses_review_due_idx" ON "courses" USING btree ("review_due");
  CREATE INDEX "courses_updated_at_idx" ON "courses" USING btree ("updated_at");
  CREATE INDEX "courses_created_at_idx" ON "courses" USING btree ("created_at");
  CREATE INDEX "courses__status_idx" ON "courses" USING btree ("_status");
  CREATE UNIQUE INDEX "partner_slug_idx" ON "courses" USING btree ("partner_id","slug");
  CREATE INDEX "partner_level_idx" ON "courses" USING btree ("partner_id","level");
  CREATE INDEX "_courses_v_parent_idx" ON "_courses_v" USING btree ("parent_id");
  CREATE INDEX "_courses_v_version_version_partner_idx" ON "_courses_v" USING btree ("version_partner_id");
  CREATE INDEX "_courses_v_version_version_subject_idx" ON "_courses_v" USING btree ("version_subject");
  CREATE INDEX "_courses_v_version_version_review_due_idx" ON "_courses_v" USING btree ("version_review_due");
  CREATE INDEX "_courses_v_version_version_updated_at_idx" ON "_courses_v" USING btree ("version_updated_at");
  CREATE INDEX "_courses_v_version_version_created_at_idx" ON "_courses_v" USING btree ("version_created_at");
  CREATE INDEX "_courses_v_version_version__status_idx" ON "_courses_v" USING btree ("version__status");
  CREATE INDEX "_courses_v_created_at_idx" ON "_courses_v" USING btree ("created_at");
  CREATE INDEX "_courses_v_updated_at_idx" ON "_courses_v" USING btree ("updated_at");
  CREATE INDEX "_courses_v_latest_idx" ON "_courses_v" USING btree ("latest");
  CREATE INDEX "version_partner_version_slug_idx" ON "_courses_v" USING btree ("version_partner_id","version_slug");
  CREATE INDEX "version_partner_version_level_idx" ON "_courses_v" USING btree ("version_partner_id","version_level");
  CREATE INDEX "essentials_short_link_idx" ON "essentials" USING btree ("short_link_id");
  CREATE INDEX "essentials_review_due_idx" ON "essentials" USING btree ("review_due");
  CREATE INDEX "essentials_updated_at_idx" ON "essentials" USING btree ("updated_at");
  CREATE INDEX "essentials_created_at_idx" ON "essentials" USING btree ("created_at");
  CREATE INDEX "essentials__status_idx" ON "essentials" USING btree ("_status");
  CREATE INDEX "_essentials_v_parent_idx" ON "_essentials_v" USING btree ("parent_id");
  CREATE INDEX "_essentials_v_version_version_short_link_idx" ON "_essentials_v" USING btree ("version_short_link_id");
  CREATE INDEX "_essentials_v_version_version_review_due_idx" ON "_essentials_v" USING btree ("version_review_due");
  CREATE INDEX "_essentials_v_version_version_updated_at_idx" ON "_essentials_v" USING btree ("version_updated_at");
  CREATE INDEX "_essentials_v_version_version_created_at_idx" ON "_essentials_v" USING btree ("version_created_at");
  CREATE INDEX "_essentials_v_version_version__status_idx" ON "_essentials_v" USING btree ("version__status");
  CREATE INDEX "_essentials_v_created_at_idx" ON "_essentials_v" USING btree ("created_at");
  CREATE INDEX "_essentials_v_updated_at_idx" ON "_essentials_v" USING btree ("updated_at");
  CREATE INDEX "_essentials_v_latest_idx" ON "_essentials_v" USING btree ("latest");
  CREATE UNIQUE INDEX "guide_pages_slug_idx" ON "guide_pages" USING btree ("slug");
  CREATE INDEX "guide_pages_review_due_idx" ON "guide_pages" USING btree ("review_due");
  CREATE INDEX "guide_pages_updated_at_idx" ON "guide_pages" USING btree ("updated_at");
  CREATE INDEX "guide_pages_created_at_idx" ON "guide_pages" USING btree ("created_at");
  CREATE INDEX "guide_pages__status_idx" ON "guide_pages" USING btree ("_status");
  CREATE INDEX "_guide_pages_v_parent_idx" ON "_guide_pages_v" USING btree ("parent_id");
  CREATE INDEX "_guide_pages_v_version_version_slug_idx" ON "_guide_pages_v" USING btree ("version_slug");
  CREATE INDEX "_guide_pages_v_version_version_review_due_idx" ON "_guide_pages_v" USING btree ("version_review_due");
  CREATE INDEX "_guide_pages_v_version_version_updated_at_idx" ON "_guide_pages_v" USING btree ("version_updated_at");
  CREATE INDEX "_guide_pages_v_version_version_created_at_idx" ON "_guide_pages_v" USING btree ("version_created_at");
  CREATE INDEX "_guide_pages_v_version_version__status_idx" ON "_guide_pages_v" USING btree ("version__status");
  CREATE INDEX "_guide_pages_v_created_at_idx" ON "_guide_pages_v" USING btree ("created_at");
  CREATE INDEX "_guide_pages_v_updated_at_idx" ON "_guide_pages_v" USING btree ("updated_at");
  CREATE INDEX "_guide_pages_v_latest_idx" ON "_guide_pages_v" USING btree ("latest");
  CREATE INDEX "offerings_course_idx" ON "offerings" USING btree ("course_id");
  CREATE INDEX "offerings_campus_idx" ON "offerings" USING btree ("campus_id");
  CREATE INDEX "offerings_review_due_idx" ON "offerings" USING btree ("review_due");
  CREATE INDEX "offerings_updated_at_idx" ON "offerings" USING btree ("updated_at");
  CREATE INDEX "offerings_created_at_idx" ON "offerings" USING btree ("created_at");
  CREATE INDEX "offerings__status_idx" ON "offerings" USING btree ("_status");
  CREATE INDEX "course_campus_idx" ON "offerings" USING btree ("course_id","campus_id");
  CREATE UNIQUE INDEX "course_campus_intakeYear_intakeMonth_idx" ON "offerings" USING btree ("course_id","campus_id","intake_year","intake_month");
  CREATE INDEX "_offerings_v_parent_idx" ON "_offerings_v" USING btree ("parent_id");
  CREATE INDEX "_offerings_v_version_version_course_idx" ON "_offerings_v" USING btree ("version_course_id");
  CREATE INDEX "_offerings_v_version_version_campus_idx" ON "_offerings_v" USING btree ("version_campus_id");
  CREATE INDEX "_offerings_v_version_version_review_due_idx" ON "_offerings_v" USING btree ("version_review_due");
  CREATE INDEX "_offerings_v_version_version_updated_at_idx" ON "_offerings_v" USING btree ("version_updated_at");
  CREATE INDEX "_offerings_v_version_version_created_at_idx" ON "_offerings_v" USING btree ("version_created_at");
  CREATE INDEX "_offerings_v_version_version__status_idx" ON "_offerings_v" USING btree ("version__status");
  CREATE INDEX "_offerings_v_created_at_idx" ON "_offerings_v" USING btree ("created_at");
  CREATE INDEX "_offerings_v_updated_at_idx" ON "_offerings_v" USING btree ("updated_at");
  CREATE INDEX "_offerings_v_latest_idx" ON "_offerings_v" USING btree ("latest");
  CREATE INDEX "version_course_version_campus_idx" ON "_offerings_v" USING btree ("version_course_id","version_campus_id");
  CREATE INDEX "compound_index_idx" ON "_offerings_v" USING btree ("version_course_id","version_campus_id","version_intake_year","version_intake_month");
  CREATE UNIQUE INDEX "pages_slug_idx" ON "pages" USING btree ("slug");
  CREATE INDEX "pages_updated_at_idx" ON "pages" USING btree ("updated_at");
  CREATE INDEX "pages_created_at_idx" ON "pages" USING btree ("created_at");
  CREATE INDEX "pages__status_idx" ON "pages" USING btree ("_status");
  CREATE INDEX "_pages_v_parent_idx" ON "_pages_v" USING btree ("parent_id");
  CREATE INDEX "_pages_v_version_version_slug_idx" ON "_pages_v" USING btree ("version_slug");
  CREATE INDEX "_pages_v_version_version_updated_at_idx" ON "_pages_v" USING btree ("version_updated_at");
  CREATE INDEX "_pages_v_version_version_created_at_idx" ON "_pages_v" USING btree ("version_created_at");
  CREATE INDEX "_pages_v_version_version__status_idx" ON "_pages_v" USING btree ("version__status");
  CREATE INDEX "_pages_v_created_at_idx" ON "_pages_v" USING btree ("created_at");
  CREATE INDEX "_pages_v_updated_at_idx" ON "_pages_v" USING btree ("updated_at");
  CREATE INDEX "_pages_v_latest_idx" ON "_pages_v" USING btree ("latest");
  CREATE UNIQUE INDEX "partners_slug_idx" ON "partners" USING btree ("slug");
  CREATE INDEX "partners_logo_idx" ON "partners" USING btree ("logo_id");
  CREATE INDEX "partners_archived_at_idx" ON "partners" USING btree ("archived_at");
  CREATE INDEX "partners_review_due_idx" ON "partners" USING btree ("review_due");
  CREATE INDEX "partners_updated_at_idx" ON "partners" USING btree ("updated_at");
  CREATE INDEX "partners_created_at_idx" ON "partners" USING btree ("created_at");
  CREATE INDEX "partners__status_idx" ON "partners" USING btree ("_status");
  CREATE INDEX "_partners_v_parent_idx" ON "_partners_v" USING btree ("parent_id");
  CREATE INDEX "_partners_v_version_version_slug_idx" ON "_partners_v" USING btree ("version_slug");
  CREATE INDEX "_partners_v_version_version_logo_idx" ON "_partners_v" USING btree ("version_logo_id");
  CREATE INDEX "_partners_v_version_version_archived_at_idx" ON "_partners_v" USING btree ("version_archived_at");
  CREATE INDEX "_partners_v_version_version_review_due_idx" ON "_partners_v" USING btree ("version_review_due");
  CREATE INDEX "_partners_v_version_version_updated_at_idx" ON "_partners_v" USING btree ("version_updated_at");
  CREATE INDEX "_partners_v_version_version_created_at_idx" ON "_partners_v" USING btree ("version_created_at");
  CREATE INDEX "_partners_v_version_version__status_idx" ON "_partners_v" USING btree ("version__status");
  CREATE INDEX "_partners_v_created_at_idx" ON "_partners_v" USING btree ("created_at");
  CREATE INDEX "_partners_v_updated_at_idx" ON "_partners_v" USING btree ("updated_at");
  CREATE INDEX "_partners_v_latest_idx" ON "_partners_v" USING btree ("latest");
  CREATE INDEX "scholarships_partner_idx" ON "scholarships" USING btree ("partner_id");
  CREATE INDEX "scholarships_deadline_idx" ON "scholarships" USING btree ("deadline");
  CREATE INDEX "scholarships_review_due_idx" ON "scholarships" USING btree ("review_due");
  CREATE INDEX "scholarships_updated_at_idx" ON "scholarships" USING btree ("updated_at");
  CREATE INDEX "scholarships_created_at_idx" ON "scholarships" USING btree ("created_at");
  CREATE INDEX "scholarships__status_idx" ON "scholarships" USING btree ("_status");
  CREATE INDEX "_scholarships_v_parent_idx" ON "_scholarships_v" USING btree ("parent_id");
  CREATE INDEX "_scholarships_v_version_version_partner_idx" ON "_scholarships_v" USING btree ("version_partner_id");
  CREATE INDEX "_scholarships_v_version_version_deadline_idx" ON "_scholarships_v" USING btree ("version_deadline");
  CREATE INDEX "_scholarships_v_version_version_review_due_idx" ON "_scholarships_v" USING btree ("version_review_due");
  CREATE INDEX "_scholarships_v_version_version_updated_at_idx" ON "_scholarships_v" USING btree ("version_updated_at");
  CREATE INDEX "_scholarships_v_version_version_created_at_idx" ON "_scholarships_v" USING btree ("version_created_at");
  CREATE INDEX "_scholarships_v_version_version__status_idx" ON "_scholarships_v" USING btree ("version__status");
  CREATE INDEX "_scholarships_v_created_at_idx" ON "_scholarships_v" USING btree ("created_at");
  CREATE INDEX "_scholarships_v_updated_at_idx" ON "_scholarships_v" USING btree ("updated_at");
  CREATE INDEX "_scholarships_v_latest_idx" ON "_scholarships_v" USING btree ("latest");
  CREATE UNIQUE INDEX "short_links_slug_idx" ON "short_links" USING btree ("slug");
  CREATE INDEX "short_links_course_idx" ON "short_links" USING btree ("course_id");
  CREATE INDEX "short_links_partner_idx" ON "short_links" USING btree ("partner_id");
  CREATE INDEX "short_links_updated_at_idx" ON "short_links" USING btree ("updated_at");
  CREATE INDEX "short_links_created_at_idx" ON "short_links" USING btree ("created_at");
  CREATE INDEX "_short_links_v_parent_idx" ON "_short_links_v" USING btree ("parent_id");
  CREATE INDEX "_short_links_v_version_version_slug_idx" ON "_short_links_v" USING btree ("version_slug");
  CREATE INDEX "_short_links_v_version_version_course_idx" ON "_short_links_v" USING btree ("version_course_id");
  CREATE INDEX "_short_links_v_version_version_partner_idx" ON "_short_links_v" USING btree ("version_partner_id");
  CREATE INDEX "_short_links_v_version_version_updated_at_idx" ON "_short_links_v" USING btree ("version_updated_at");
  CREATE INDEX "_short_links_v_version_version_created_at_idx" ON "_short_links_v" USING btree ("version_created_at");
  CREATE INDEX "_short_links_v_created_at_idx" ON "_short_links_v" USING btree ("created_at");
  CREATE INDEX "_short_links_v_updated_at_idx" ON "_short_links_v" USING btree ("updated_at");
  CREATE UNIQUE INDEX "visa_steps_step_order_idx" ON "visa_steps" USING btree ("step_order");
  CREATE INDEX "visa_steps_review_due_idx" ON "visa_steps" USING btree ("review_due");
  CREATE INDEX "visa_steps_updated_at_idx" ON "visa_steps" USING btree ("updated_at");
  CREATE INDEX "visa_steps_created_at_idx" ON "visa_steps" USING btree ("created_at");
  CREATE INDEX "visa_steps__status_idx" ON "visa_steps" USING btree ("_status");
  CREATE INDEX "_visa_steps_v_parent_idx" ON "_visa_steps_v" USING btree ("parent_id");
  CREATE INDEX "_visa_steps_v_version_version_step_order_idx" ON "_visa_steps_v" USING btree ("version_step_order");
  CREATE INDEX "_visa_steps_v_version_version_review_due_idx" ON "_visa_steps_v" USING btree ("version_review_due");
  CREATE INDEX "_visa_steps_v_version_version_updated_at_idx" ON "_visa_steps_v" USING btree ("version_updated_at");
  CREATE INDEX "_visa_steps_v_version_version_created_at_idx" ON "_visa_steps_v" USING btree ("version_created_at");
  CREATE INDEX "_visa_steps_v_version_version__status_idx" ON "_visa_steps_v" USING btree ("version__status");
  CREATE INDEX "_visa_steps_v_created_at_idx" ON "_visa_steps_v" USING btree ("created_at");
  CREATE INDEX "_visa_steps_v_updated_at_idx" ON "_visa_steps_v" USING btree ("updated_at");
  CREATE INDEX "_visa_steps_v_latest_idx" ON "_visa_steps_v" USING btree ("latest");
  CREATE INDEX "media_uploaded_by_idx" ON "media" USING btree ("uploaded_by_id");
  CREATE INDEX "media_updated_at_idx" ON "media" USING btree ("updated_at");
  CREATE INDEX "media_created_at_idx" ON "media" USING btree ("created_at");
  CREATE UNIQUE INDEX "media_filename_idx" ON "media" USING btree ("filename");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_campuses_fk" FOREIGN KEY ("campuses_id") REFERENCES "public"."campuses"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_cost_figures_fk" FOREIGN KEY ("cost_figures_id") REFERENCES "public"."cost_figures"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_courses_fk" FOREIGN KEY ("courses_id") REFERENCES "public"."courses"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_essentials_fk" FOREIGN KEY ("essentials_id") REFERENCES "public"."essentials"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_guide_pages_fk" FOREIGN KEY ("guide_pages_id") REFERENCES "public"."guide_pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_offerings_fk" FOREIGN KEY ("offerings_id") REFERENCES "public"."offerings"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_pages_fk" FOREIGN KEY ("pages_id") REFERENCES "public"."pages"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_partners_fk" FOREIGN KEY ("partners_id") REFERENCES "public"."partners"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_scholarships_fk" FOREIGN KEY ("scholarships_id") REFERENCES "public"."scholarships"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_short_links_fk" FOREIGN KEY ("short_links_id") REFERENCES "public"."short_links"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_visa_steps_fk" FOREIGN KEY ("visa_steps_id") REFERENCES "public"."visa_steps"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_media_fk" FOREIGN KEY ("media_id") REFERENCES "public"."media"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_campuses_id_idx" ON "payload_locked_documents_rels" USING btree ("campuses_id");
  CREATE INDEX "payload_locked_documents_rels_cost_figures_id_idx" ON "payload_locked_documents_rels" USING btree ("cost_figures_id");
  CREATE INDEX "payload_locked_documents_rels_courses_id_idx" ON "payload_locked_documents_rels" USING btree ("courses_id");
  CREATE INDEX "payload_locked_documents_rels_essentials_id_idx" ON "payload_locked_documents_rels" USING btree ("essentials_id");
  CREATE INDEX "payload_locked_documents_rels_guide_pages_id_idx" ON "payload_locked_documents_rels" USING btree ("guide_pages_id");
  CREATE INDEX "payload_locked_documents_rels_offerings_id_idx" ON "payload_locked_documents_rels" USING btree ("offerings_id");
  CREATE INDEX "payload_locked_documents_rels_pages_id_idx" ON "payload_locked_documents_rels" USING btree ("pages_id");
  CREATE INDEX "payload_locked_documents_rels_partners_id_idx" ON "payload_locked_documents_rels" USING btree ("partners_id");
  CREATE INDEX "payload_locked_documents_rels_scholarships_id_idx" ON "payload_locked_documents_rels" USING btree ("scholarships_id");
  CREATE INDEX "payload_locked_documents_rels_short_links_id_idx" ON "payload_locked_documents_rels" USING btree ("short_links_id");
  CREATE INDEX "payload_locked_documents_rels_visa_steps_id_idx" ON "payload_locked_documents_rels" USING btree ("visa_steps_id");
  CREATE INDEX "payload_locked_documents_rels_media_id_idx" ON "payload_locked_documents_rels" USING btree ("media_id");`)
  await db.execute(lockdown)
}

// IF EXISTS added by hand: dropping the tables above already removes these constraints.
export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "campuses" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_campuses_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "cost_figures" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_cost_figures_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "courses" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_courses_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "essentials" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_essentials_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "guide_pages" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_guide_pages_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "offerings" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_offerings_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "pages" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_pages_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "partners" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_partners_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "scholarships" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_scholarships_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "short_links" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_short_links_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "visa_steps" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "_visa_steps_v" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "media" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "campuses" CASCADE;
  DROP TABLE "_campuses_v" CASCADE;
  DROP TABLE "cost_figures" CASCADE;
  DROP TABLE "_cost_figures_v" CASCADE;
  DROP TABLE "courses" CASCADE;
  DROP TABLE "_courses_v" CASCADE;
  DROP TABLE "essentials" CASCADE;
  DROP TABLE "_essentials_v" CASCADE;
  DROP TABLE "guide_pages" CASCADE;
  DROP TABLE "_guide_pages_v" CASCADE;
  DROP TABLE "offerings" CASCADE;
  DROP TABLE "_offerings_v" CASCADE;
  DROP TABLE "pages" CASCADE;
  DROP TABLE "_pages_v" CASCADE;
  DROP TABLE "partners" CASCADE;
  DROP TABLE "_partners_v" CASCADE;
  DROP TABLE "scholarships" CASCADE;
  DROP TABLE "_scholarships_v" CASCADE;
  DROP TABLE "short_links" CASCADE;
  DROP TABLE "_short_links_v" CASCADE;
  DROP TABLE "visa_steps" CASCADE;
  DROP TABLE "_visa_steps_v" CASCADE;
  DROP TABLE "media" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_campuses_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_cost_figures_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_courses_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_essentials_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_guide_pages_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_offerings_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_pages_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_partners_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_scholarships_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_short_links_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_visa_steps_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_media_fk";
  
  DROP INDEX "payload_locked_documents_rels_campuses_id_idx";
  DROP INDEX "payload_locked_documents_rels_cost_figures_id_idx";
  DROP INDEX "payload_locked_documents_rels_courses_id_idx";
  DROP INDEX "payload_locked_documents_rels_essentials_id_idx";
  DROP INDEX "payload_locked_documents_rels_guide_pages_id_idx";
  DROP INDEX "payload_locked_documents_rels_offerings_id_idx";
  DROP INDEX "payload_locked_documents_rels_pages_id_idx";
  DROP INDEX "payload_locked_documents_rels_partners_id_idx";
  DROP INDEX "payload_locked_documents_rels_scholarships_id_idx";
  DROP INDEX "payload_locked_documents_rels_short_links_id_idx";
  DROP INDEX "payload_locked_documents_rels_visa_steps_id_idx";
  DROP INDEX "payload_locked_documents_rels_media_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "campuses_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "cost_figures_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "courses_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "essentials_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "guide_pages_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "offerings_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "pages_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "partners_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "scholarships_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "short_links_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "visa_steps_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "media_id";
  DROP TYPE "public"."enum_campuses_status";
  DROP TYPE "public"."enum__campuses_v_version_status";
  DROP TYPE "public"."enum_cost_figures_category";
  DROP TYPE "public"."enum_cost_figures_period";
  DROP TYPE "public"."enum_cost_figures_status";
  DROP TYPE "public"."enum__cost_figures_v_version_category";
  DROP TYPE "public"."enum__cost_figures_v_version_period";
  DROP TYPE "public"."enum__cost_figures_v_version_status";
  DROP TYPE "public"."enum_courses_level";
  DROP TYPE "public"."enum_courses_mode";
  DROP TYPE "public"."enum_courses_visa_status";
  DROP TYPE "public"."enum_courses_status";
  DROP TYPE "public"."enum__courses_v_version_level";
  DROP TYPE "public"."enum__courses_v_version_mode";
  DROP TYPE "public"."enum__courses_v_version_visa_status";
  DROP TYPE "public"."enum__courses_v_version_status";
  DROP TYPE "public"."enum_essentials_category";
  DROP TYPE "public"."enum_essentials_status";
  DROP TYPE "public"."enum__essentials_v_version_category";
  DROP TYPE "public"."enum__essentials_v_version_status";
  DROP TYPE "public"."enum_guide_pages_status";
  DROP TYPE "public"."enum__guide_pages_v_version_status";
  DROP TYPE "public"."enum_offerings_currency";
  DROP TYPE "public"."enum_offerings_status";
  DROP TYPE "public"."enum__offerings_v_version_currency";
  DROP TYPE "public"."enum__offerings_v_version_status";
  DROP TYPE "public"."enum_pages_status";
  DROP TYPE "public"."enum__pages_v_version_status";
  DROP TYPE "public"."enum_partners_status";
  DROP TYPE "public"."enum__partners_v_version_status";
  DROP TYPE "public"."enum_scholarships_giver";
  DROP TYPE "public"."enum_scholarships_status";
  DROP TYPE "public"."enum__scholarships_v_version_giver";
  DROP TYPE "public"."enum__scholarships_v_version_status";
  DROP TYPE "public"."enum_short_links_kind";
  DROP TYPE "public"."enum_short_links_pillar";
  DROP TYPE "public"."enum__short_links_v_version_kind";
  DROP TYPE "public"."enum__short_links_v_version_pillar";
  DROP TYPE "public"."enum_visa_steps_status";
  DROP TYPE "public"."enum__visa_steps_v_version_status";`)
}
