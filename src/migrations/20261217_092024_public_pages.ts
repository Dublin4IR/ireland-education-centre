import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'
import { siteVersionDown, siteVersionUp } from '../db/siteVersion'

// The tables the public pages showed when this migration was written (their child tables are found from these). A table
// added to SITE_TABLES later gets its trigger from a later migration; test/integration.siteVersion.test.ts fails until it does.
const FROZEN_TABLES = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost_figures', 'essentials', 'guide_pages', 'visa_steps', 'pages', 'short_links', 'media', 'site_settings']

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_cost_figures_accommodation_type" AS ENUM('shared_room', 'own_room', 'student_residence');
  CREATE TYPE "public"."enum__cost_figures_v_version_accommodation_type" AS ENUM('shared_room', 'own_room', 'student_residence');
  ALTER TYPE "public"."enum_cost_figures_category" ADD VALUE 'insurance' BEFORE 'other';
  ALTER TYPE "public"."enum__cost_figures_v_version_category" ADD VALUE 'insurance' BEFORE 'other';
  CREATE TABLE "click_daily" (
  	"short_link_id" uuid NOT NULL,
  	"page_path" varchar NOT NULL,
  	"day" date NOT NULL,
  	"count" integer DEFAULT 0 NOT NULL,
  	CONSTRAINT "click_daily_short_link_id_page_path_day_pk" PRIMARY KEY("short_link_id","page_path","day")
  );
  
  CREATE TABLE "site_version" (
  	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
  	"n" bigint DEFAULT 0 NOT NULL
  );
  
  ALTER TABLE "cost_figures" ADD COLUMN "accommodation_type" "enum_cost_figures_accommodation_type";
  ALTER TABLE "_cost_figures_v" ADD COLUMN "version_accommodation_type" "enum__cost_figures_v_version_accommodation_type";
  ALTER TABLE "courses" ADD COLUMN "search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(subject, ''))) STORED;
  ALTER TABLE "guide_pages" ADD COLUMN "search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(title, ''))) STORED;
  ALTER TABLE "partners" ADD COLUMN "search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(name, ''))) STORED;
  ALTER TABLE "scholarships" ADD COLUMN "search" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(amount_text, '') || ' ' || coalesce(who_can_apply, ''))) STORED;
  CREATE INDEX "courses_search_gin" ON "courses" USING gin ("search") WITH (fastupdate=false);
  CREATE INDEX "guide_pages_search_gin" ON "guide_pages" USING gin ("search") WITH (fastupdate=false);
  CREATE INDEX "partners_search_gin" ON "partners" USING gin ("search") WITH (fastupdate=false);
  CREATE INDEX "scholarships_search_gin" ON "scholarships" USING gin ("search") WITH (fastupdate=false);`)
  await db.execute(siteVersionUp(FROZEN_TABLES))
  await db.execute(lockdown)
}

// Going back fails on purpose if a cost figure in the new 'insurance' category exists: the cast below cannot keep it.
// Deleting facts inside a rollback is worse than a rollback that stops, so the figure must be moved or removed by hand first.
export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(siteVersionDown)
  await db.execute(sql`
   ALTER TABLE "click_daily" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "site_version" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "click_daily" CASCADE;
  DROP TABLE "site_version" CASCADE;
  ALTER TABLE "cost_figures" ALTER COLUMN "category" SET DATA TYPE text;
  DROP TYPE "public"."enum_cost_figures_category";
  CREATE TYPE "public"."enum_cost_figures_category" AS ENUM('rent', 'food', 'transport', 'utilities', 'phone', 'other');
  ALTER TABLE "cost_figures" ALTER COLUMN "category" SET DATA TYPE "public"."enum_cost_figures_category" USING "category"::"public"."enum_cost_figures_category";
  ALTER TABLE "_cost_figures_v" ALTER COLUMN "version_category" SET DATA TYPE text;
  DROP TYPE "public"."enum__cost_figures_v_version_category";
  CREATE TYPE "public"."enum__cost_figures_v_version_category" AS ENUM('rent', 'food', 'transport', 'utilities', 'phone', 'other');
  ALTER TABLE "_cost_figures_v" ALTER COLUMN "version_category" SET DATA TYPE "public"."enum__cost_figures_v_version_category" USING "version_category"::"public"."enum__cost_figures_v_version_category";
  DROP INDEX "courses_search_gin";
  DROP INDEX "guide_pages_search_gin";
  DROP INDEX "partners_search_gin";
  DROP INDEX "scholarships_search_gin";
  ALTER TABLE "cost_figures" DROP COLUMN "accommodation_type";
  ALTER TABLE "_cost_figures_v" DROP COLUMN "version_accommodation_type";
  ALTER TABLE "courses" DROP COLUMN "search";
  ALTER TABLE "guide_pages" DROP COLUMN "search";
  ALTER TABLE "partners" DROP COLUMN "search";
  ALTER TABLE "scholarships" DROP COLUMN "search";
  DROP TYPE "public"."enum_cost_figures_accommodation_type";
  DROP TYPE "public"."enum__cost_figures_v_version_accommodation_type";`)
}
