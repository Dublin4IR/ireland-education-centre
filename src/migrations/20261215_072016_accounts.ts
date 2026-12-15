import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TYPE "public"."enum_accounts_kind" AS ENUM('student', 'company');
  CREATE TYPE "public"."enum_accounts_level_wanted" AS ENUM('bachelor', 'master', 'diploma', 'short', 'not_sure');
  CREATE TABLE "accounts_sessions" (
  	"_order" integer NOT NULL,
  	"_parent_id" uuid NOT NULL,
  	"id" varchar PRIMARY KEY NOT NULL,
  	"created_at" timestamp(3) with time zone,
  	"expires_at" timestamp(3) with time zone NOT NULL
  );
  
  CREATE TABLE "accounts" (
  	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  	"kind" "enum_accounts_kind" NOT NULL,
  	"name" varchar NOT NULL,
  	"date_of_birth" timestamp(3) with time zone,
  	"phone" varchar,
  	"country" varchar,
  	"level_wanted" "enum_accounts_level_wanted",
  	"intake_wanted" varchar,
  	"marketing_consent" boolean DEFAULT false NOT NULL,
  	"marketing_consent_at" timestamp(3) with time zone,
  	"last_signin_at" timestamp(3) with time zone,
  	"dormant_warned_at" timestamp(3) with time zone,
  	"pending_email" varchar,
  	"pending_email_token_hash" varchar,
  	"pending_email_expires_at" timestamp(3) with time zone,
  	"created_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"updated_at" timestamp(3) with time zone DEFAULT now() NOT NULL,
  	"email" varchar NOT NULL,
  	"reset_password_token" varchar,
  	"reset_password_expiration" timestamp(3) with time zone,
  	"salt" varchar,
  	"hash" varchar,
  	"reset_password_requested_at" timestamp(3) with time zone,
  	"_verified" boolean,
  	"_verificationtoken" varchar,
  	"login_attempts" numeric DEFAULT 0,
  	"lock_until" timestamp(3) with time zone
  );
  
  CREATE TABLE "form_rate" (
  	"key_hash" varchar NOT NULL,
  	"hour" timestamp (3) with time zone NOT NULL,
  	"count" integer NOT NULL,
  	CONSTRAINT "form_rate_key_hash_hour_pk" PRIMARY KEY("key_hash","hour")
  );
  
  ALTER TABLE "payload_locked_documents_rels" ADD COLUMN "accounts_id" uuid;
  ALTER TABLE "payload_preferences_rels" ADD COLUMN "accounts_id" uuid;
  ALTER TABLE "accounts_sessions" ADD CONSTRAINT "accounts_sessions_parent_id_fk" FOREIGN KEY ("_parent_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "accounts_sessions_order_idx" ON "accounts_sessions" USING btree ("_order");
  CREATE INDEX "accounts_sessions_parent_id_idx" ON "accounts_sessions" USING btree ("_parent_id");
  CREATE INDEX "accounts_last_signin_at_idx" ON "accounts" USING btree ("last_signin_at");
  CREATE INDEX "accounts_pending_email_token_hash_idx" ON "accounts" USING btree ("pending_email_token_hash");
  CREATE INDEX "accounts_created_at_idx" ON "accounts" USING btree ("created_at");
  CREATE INDEX "accounts_updated_at_idx" ON "accounts" USING btree ("updated_at");
  CREATE UNIQUE INDEX "accounts_email_idx" ON "accounts" USING btree ("email");
  ALTER TABLE "payload_locked_documents_rels" ADD CONSTRAINT "payload_locked_documents_rels_accounts_fk" FOREIGN KEY ("accounts_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
  ALTER TABLE "payload_preferences_rels" ADD CONSTRAINT "payload_preferences_rels_accounts_fk" FOREIGN KEY ("accounts_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;
  CREATE INDEX "payload_locked_documents_rels_accounts_id_idx" ON "payload_locked_documents_rels" USING btree ("accounts_id");
  CREATE INDEX "payload_preferences_rels_accounts_id_idx" ON "payload_preferences_rels" USING btree ("accounts_id");`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   ALTER TABLE "accounts_sessions" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "accounts" DISABLE ROW LEVEL SECURITY;
  ALTER TABLE "form_rate" DISABLE ROW LEVEL SECURITY;
  DROP TABLE "accounts_sessions" CASCADE;
  DROP TABLE "accounts" CASCADE;
  DROP TABLE "form_rate" CASCADE;
  ALTER TABLE "payload_locked_documents_rels" DROP CONSTRAINT IF EXISTS "payload_locked_documents_rels_accounts_fk";
  
  ALTER TABLE "payload_preferences_rels" DROP CONSTRAINT IF EXISTS "payload_preferences_rels_accounts_fk";
  
  DROP INDEX "payload_locked_documents_rels_accounts_id_idx";
  DROP INDEX "payload_preferences_rels_accounts_id_idx";
  ALTER TABLE "payload_locked_documents_rels" DROP COLUMN "accounts_id";
  ALTER TABLE "payload_preferences_rels" DROP COLUMN "accounts_id";
  DROP TYPE "public"."enum_accounts_kind";
  DROP TYPE "public"."enum_accounts_level_wanted";`)
}
