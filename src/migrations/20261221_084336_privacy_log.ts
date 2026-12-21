import { MigrateUpArgs, MigrateDownArgs, sql } from '@payloadcms/db-postgres'
import { lockdown } from '../db/lockdown'

export async function up({ db, payload, req }: MigrateUpArgs): Promise<void> {
  await db.execute(sql`
   CREATE TABLE "privacy_log" (
  	"id" bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY (sequence name "privacy_log_id_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1),
  	"at" timestamp (3) with time zone DEFAULT now() NOT NULL,
  	"user_id" uuid NOT NULL,
  	"action" varchar NOT NULL,
  	"format" varchar,
  	"account_id" uuid,
  	"counts" jsonb,
  	"reference" varchar NOT NULL,
  	CONSTRAINT "privacy_log_reference_check" CHECK ("privacy_log"."reference" ~ '^[A-Za-z0-9/_-]{3,30}$' AND "privacy_log"."reference" ~ '[0-9]')
  );`)
  await db.execute(lockdown)
}

export async function down({ db, payload, req }: MigrateDownArgs): Promise<void> {
  await db.execute(sql`
   DROP TABLE "privacy_log" CASCADE;`)
}
