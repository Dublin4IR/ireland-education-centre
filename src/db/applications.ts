import { sql } from '@payloadcms/db-postgres'

// The eight statuses of an application (D-194), added to whatever list is there. Their keys are used in the code and in
// rows, so they are fixed; Admin edits the labels in the site settings. Adds only the missing ones, so it can run twice,
// and sets which of the eight close an application, because the site settings never let that change for them.
export const FIXED_STATUSES = ['started', 'sent_to_iec', 'documents_needed', 'sent_to_university', 'offer', 'enrolled', 'refused', 'withdrawn']
export const seedStatuses = sql`
INSERT INTO site_settings (updated_at, created_at) SELECT now(), now() WHERE NOT EXISTS (SELECT 1 FROM site_settings);
INSERT INTO site_settings_application_statuses (_order, _parent_id, id, key, label, is_closing, default_outcome)
SELECT s.n + (SELECT coalesce(max(_order), 0) FROM site_settings_application_statuses), (SELECT id FROM site_settings ORDER BY created_at LIMIT 1),
  gen_random_uuid()::text, s.key, s.label, s.outcome IS NOT NULL, s.outcome::enum_status_default_outcome
FROM (VALUES
  (1, 'started', 'Started', NULL),
  (2, 'sent_to_iec', 'Sent to IEC', NULL),
  (3, 'documents_needed', 'Documents needed', NULL),
  (4, 'sent_to_university', 'Sent to university', NULL),
  (5, 'offer', 'Offer', NULL),
  (6, 'enrolled', 'Enrolled', 'enrolled'),
  (7, 'refused', 'Refused', 'refused'),
  (8, 'withdrawn', 'Withdrawn', 'withdrawn')
) AS s (n, key, label, outcome)
WHERE NOT EXISTS (SELECT 1 FROM site_settings_application_statuses t WHERE t.key = s.key);
UPDATE site_settings_application_statuses
SET is_closing = key IN ('enrolled', 'refused', 'withdrawn'),
  default_outcome = CASE WHEN key IN ('enrolled', 'refused', 'withdrawn') THEN key::enum_status_default_outcome END
WHERE key IN ('started', 'sent_to_iec', 'documents_needed', 'sent_to_university', 'offer', 'enrolled', 'refused', 'withdrawn');`

// An application keeps its own copy of the student's name and email, for the record that outlives the account (doc 07
// 4.5). A trigger, because the email changes in plain SQL (confirm-email-change) and the name through Payload; and its
// query sees an application made while the account row was locked, which one statement of ours would not.
// It runs with the rights of whoever changes the account: for a database role without a row level security policy on
// `applications` it finds no rows and raises no error, and the copies quietly go stale.
export const copyPersonUp = sql`
CREATE FUNCTION public.applications_copy_person() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.applications SET student_name = NEW.name, student_email = NEW.email WHERE student_id = NEW.id;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.applications_copy_person() FROM PUBLIC;
CREATE TRIGGER applications_copy_person AFTER UPDATE ON public.accounts FOR EACH ROW
  WHEN (OLD.name IS DISTINCT FROM NEW.name OR OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION public.applications_copy_person();`

export const copyPersonDown = sql`
DROP TRIGGER applications_copy_person ON public.accounts;
DROP FUNCTION public.applications_copy_person();`
