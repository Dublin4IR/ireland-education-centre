# Runbook

How to run and fix the IEC platform. Started in M0; each milestone adds its part.

## Local setup

See `CLAUDE.md`, Commands.

## CI

`.github/workflows/checks.yml` runs two jobs on every pull request. Both are required on `main`:
- `lint`: `npm audit --audit-level=high`, ESLint, `tsc`, `next build`.
- `test`: migrations on a throwaway Supabase-image Postgres, a missing-migration check, then all tests.

Pull requests merge by squash, automatically once both are green (D-176).

## Staff access

- **First Admin:** on an empty database, `/admin` offers a form to create the first person, who always becomes an Admin. Anyone who can open the site can use it, so fill it in right after the first migration, before the address is shared. That Admin then adds the second one.
- **Two active Admins must remain.** Until there are three, no Admin can be deactivated or given another role. Adding people is never limited.
- **Someone leaves:** set "Deactivated At" on their page. Their sessions end at once and their 2-step secret is cleared.
- **Lost phone:** another Admin presses "Reset 2-step login" on the person's page (or `POST /api/users/<id>/reset-2fa`). Each reset is in the table `totp_reset_log`. Nobody can reset themselves.
- **Last resort, by hand in SQL:** a trigger refuses direct changes to `role`, `deactivated_at` and `totp_secret`. Inside one transaction, run `SET LOCAL iec.staff_change = 'on';` before the `UPDATE`.
- **A login fails once with "Something went wrong"** while an Admin is changing that person: the same trigger stopped Payload from writing back an old copy of the row. Signing in again works.

## Student accounts

Vercel settings the code depends on:
- `SITE_URL`: the site's own https address. Links in emails use it; a deployment without it does not start.
- "Enable access to System Environment Variables" ticked. The code reads `VERCEL` to know that it may trust Vercel's
  visitor address header. Without it all visitors share one form allowance, and the log says
  `form limit: no visitor address`.

After the first deployment, check that a visitor cannot choose their own address: send 11 sign-up requests with a
different made-up `x-vercel-forwarded-for` each time. The 11th must answer 429.

Forms that take an email (sign-up, resend, forgot password, change email) answer first and work after. If someone says
no email came, look in the log for `accounts: work after the answer failed`.

The form limit is 10 calls an hour per address and form. To clear it: `DELETE FROM form_rate;`

## Not set up yet

- Supabase project `iec-preview`: waiting for the Supabase plan decision (Q-035).
- Vercel project `iec` and the deployed skeleton: waits for the database.
- Sentry project `iec`.
