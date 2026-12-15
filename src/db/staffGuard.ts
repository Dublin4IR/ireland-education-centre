import { sql } from '@payloadcms/db-postgres'

// Payload's login, refresh and logout read the whole staff row and write all of it back later. A login in
// progress could therefore undo a deactivation, a demotion or a 2-step reset that landed in between.
// This trigger refuses any write that changes those columns unless src/staff/rules.ts allowed it in the same
// transaction; the late login fails and the person tries again.
// By hand in psql: BEGIN; SET LOCAL iec.staff_change = 'on'; UPDATE users ...; COMMIT;
export const staffGuardUp = sql`
CREATE FUNCTION public.users_staff_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF current_setting('iec.staff_change', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION 'role, deactivated_at and totp_secret change only through the staff rules';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.users_staff_guard() FROM PUBLIC;
CREATE TRIGGER users_staff_guard BEFORE UPDATE ON public.users FOR EACH ROW
  WHEN (OLD.role IS DISTINCT FROM NEW.role
     OR OLD.deactivated_at IS DISTINCT FROM NEW.deactivated_at
     OR OLD.totp_secret IS DISTINCT FROM NEW.totp_secret)
  EXECUTE FUNCTION public.users_staff_guard();`

export const staffGuardDown = sql`
DROP TRIGGER users_staff_guard ON public.users;
DROP FUNCTION public.users_staff_guard();`
