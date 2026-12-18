import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_company_members_member_role" AS ENUM('company_admin', 'member');
  CREATE TABLE "companies" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"name" varchar NOT NULL,
  	"main_contact_account_id" uuid,
  	"trusted" boolean DEFAULT false,
  	"blocked" boolean DEFAULT false,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  CREATE TABLE "company_members" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"company_id" uuid,
  	"account_id" uuid,
  	"invite_email" varchar,
  	"member_role" "enum_company_members_member_role" NOT NULL,
  	"invite_token_hash" varchar,
  	"invite_expires_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL
  );
  
  ALTER TABLE "quote_requests" ADD COLUMN "company_id" uuid;
  ALTER TABLE "quote_requests" ADD COLUMN "company_note" varchar;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "companies_id" uuid;
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "company_members_id" uuid;
  ALTER TABLE "companies" ADD CONSTRAINT "companies_main_contact_account_id_accounts_id_fk" FOREIGN KEY ("main_contact_account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "company_members" ADD CONSTRAINT "company_members_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "company_members" ADD CONSTRAINT "company_members_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE set null ON UPDATE no action;
  CREATE INDEX "companies_main_contact_account_idx" ON "companies" USING btree ("main_contact_account_id");
  CREATE INDEX "companies_created_at_idx" ON "companies" USING btree ("created_at");
  CREATE INDEX "companies_updated_at_idx" ON "companies" USING btree ("updated_at");
  CREATE INDEX "company_members_company_idx" ON "company_members" USING btree ("company_id");
  CREATE INDEX "company_members_account_idx" ON "company_members" USING btree ("account_id");
  CREATE UNIQUE INDEX "company_members_invite_token_hash_idx" ON "company_members" USING btree ("invite_token_hash");
  CREATE INDEX "company_members_created_at_idx" ON "company_members" USING btree ("created_at");
  CREATE INDEX "company_members_updated_at_idx" ON "company_members" USING btree ("updated_at");
  CREATE UNIQUE INDEX "company_members_company_account_idx" ON "company_members" USING btree ("company_id","account_id");
  CREATE UNIQUE INDEX "company_members_waiting_email_idx" ON "company_members" USING btree ("company_id","invite_email") WHERE "company_members"."account_id" IS NULL;
  ALTER TABLE "quote_requests" ADD CONSTRAINT "quote_requests_company_id_companies_id_fk" FOREIGN KEY ("company_id") REFERENCES "public"."companies"("id") ON DELETE set null ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_companies_fk" FOREIGN KEY ("companies_id") REFERENCES "public"."companies"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_company_members_fk" FOREIGN KEY ("company_members_id") REFERENCES "public"."company_members"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "quote_requests_company_idx" ON "quote_requests" USING btree ("company_id");
  CREATE INDEX "payload_locked_documents_rels_companies_id_idx" ON "payload_locked_documents_rels" USING btree ("companies_id");
  CREATE INDEX "payload_locked_documents_rels_company_members_id_idx" ON "payload_locked_documents_rels" USING btree ("company_members_id");`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "companies" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "company_members" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "companies" CASCADE;
  DROP TABLE "company_members" CASCADE;
  ALTER TABLE "quote_requests" DROP CONSTRAINT IF EXISTS "quote_requests_company_id_companies_id_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_companies_fk";
  
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_company_members_fk";
  
  DROP INDEX "quote_requests_company_idx";
  DROP INDEX "payload_locked_documents_rels_companies_id_idx";
  DROP INDEX "payload_locked_documents_rels_company_members_id_idx";
  ALTER TABLE "quote_requests" DROP COLUMN "company_id";
  ALTER TABLE "quote_requests" DROP COLUMN "company_note";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "companies_id";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "company_members_id";
  DROP TYPE "public"."enum_company_members_member_role";`)
}
