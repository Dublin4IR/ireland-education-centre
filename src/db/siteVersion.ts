import { sql } from '@payloadcms/db-postgres'

// The public site caches every read under one version number (src/site/versioned.ts): the single row of `site_version`.
// The number is raised by the database itself, once per transaction, at COMMIT, for any change to a row the public
// pages show: through Payload, from a script, or by hand in psql. Raising it at commit means nothing is locked while
// the transaction runs (a row lock held to the end made two long saves deadlock), and a rollback, or a rollback to a
// savepoint, raises nothing: the deferred events of the rolled back part are dropped by Postgres.
// Not covered: TRUNCATE (constraint triggers cannot fire on it) and a load with session_replication_role = replica.
// After either, run:  INSERT INTO site_version (id, n) VALUES (1, (extract(epoch FROM clock_timestamp()) * 1000)::bigint) ON CONFLICT (id) DO UPDATE SET n = GREATEST(site_version.n + 1, EXCLUDED.n);
// The number is the time in milliseconds, or the old number plus one if that is higher, so it is never reused: not after
// the row is deleted, not after the migration is rolled back and run again. (The site reads straight from the database
// while the row is missing: src/site/versioned.ts.)
//
// The tables are these, and every table below them (array fields, localised and relationship tables: a foreign key
// from a column named parent_id or _parent_id), except version tables (names that start with an underscore: drafts
// are not public). test/integration.siteVersion.test.ts fails if a table found this way has no trigger.
export const SITE_TABLES = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost_figures', 'essentials', 'guide_pages', 'visa_steps', 'pages', 'short_links', 'media', 'site_settings']

// The tables below the given ones, as SQL that returns one column `t`.
export const tablesUnder = (names: readonly string[]) => `
  WITH RECURSIVE closure(t) AS (
    SELECT unnest(ARRAY[${names.map((n) => `'${n}'`).join(', ')}])
    UNION
    SELECT (child.relname::text COLLATE "default") FROM closure k
      JOIN pg_class parent ON parent.relname = k.t AND parent.relnamespace = 'public'::regnamespace
      JOIN pg_constraint c ON c.confrelid = parent.oid AND c.contype = 'f' AND array_length(c.conkey, 1) = 1
      JOIN pg_class child ON child.oid = c.conrelid AND child.relnamespace = 'public'::regnamespace
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1] AND a.attname IN ('parent_id', '_parent_id')
     WHERE child.relname NOT LIKE '\\_%'
  ) SELECT t FROM closure`

// The migration passes its own frozen list of tables, so adding a table here later does not change what an old migration does.
export const siteVersionUp = (tables: readonly string[]) => sql.raw(`
CREATE FUNCTION public.site_version_bump() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $fn$
BEGIN
  IF current_setting('iec.site_version_raised', true) IS DISTINCT FROM 'on' THEN
    INSERT INTO public.site_version (id, n) VALUES (1, (extract(epoch FROM clock_timestamp()) * 1000)::bigint)
      ON CONFLICT (id) DO UPDATE SET n = GREATEST(public.site_version.n + 1, EXCLUDED.n);
    PERFORM set_config('iec.site_version_raised', 'on', true);
  END IF;
  RETURN NULL;
END $fn$;
REVOKE ALL ON FUNCTION public.site_version_bump() FROM PUBLIC;
DO $do$
DECLARE tbl text;
BEGIN
  FOR tbl IN ${tablesUnder(tables)} LOOP
    EXECUTE format('CREATE CONSTRAINT TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON public.%I DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.site_version_bump()', 'site_version_' || tbl, tbl);
  END LOOP;
END $do$;`)

export const siteVersionDown = sql`DROP FUNCTION public.site_version_bump() CASCADE;`
