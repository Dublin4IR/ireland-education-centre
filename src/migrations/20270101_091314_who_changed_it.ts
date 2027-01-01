import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "campuses" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_campuses_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "cost_figures" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_cost_figures_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "courses" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_courses_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "essentials" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_essentials_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "guide_pages" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_guide_pages_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "offerings" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_offerings_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "partners" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_partners_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "scholarships" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_scholarships_v" ADD COLUMN "version_changed_by" varchar;
  ALTER TABLE "visa_steps" ADD COLUMN "changed_by" varchar;
  ALTER TABLE "_visa_steps_v" ADD COLUMN "version_changed_by" varchar;`)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "campuses" DROP COLUMN "changed_by";
  ALTER TABLE "_campuses_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "cost_figures" DROP COLUMN "changed_by";
  ALTER TABLE "_cost_figures_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "courses" DROP COLUMN "changed_by";
  ALTER TABLE "_courses_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "essentials" DROP COLUMN "changed_by";
  ALTER TABLE "_essentials_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "guide_pages" DROP COLUMN "changed_by";
  ALTER TABLE "_guide_pages_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "offerings" DROP COLUMN "changed_by";
  ALTER TABLE "_offerings_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "partners" DROP COLUMN "changed_by";
  ALTER TABLE "_partners_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "scholarships" DROP COLUMN "changed_by";
  ALTER TABLE "_scholarships_v" DROP COLUMN "version_changed_by";
  ALTER TABLE "visa_steps" DROP COLUMN "changed_by";
  ALTER TABLE "_visa_steps_v" DROP COLUMN "version_changed_by";`)
}
