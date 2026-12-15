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

**Download my data** (`POST /api/accounts/export`) makes its PDF with Typst and the fonts in `src/accounts/fonts`: Latin,
Cyrillic, Greek, Bengali, Devanagari (Hindi, Nepali), Arabic and Chinese. Other letters print as empty boxes; the JSON
has them right. To add a script, put its Noto font in that folder and its name in `src/accounts/exportPdf.ts`.
- After a Typst upgrade, look at a PDF with names in each script: the tests prove the right font is used, not that the
  letters are joined and ordered well.
- A PDF made on your own machine can borrow fonts installed there. To see what the server makes, run it in a container
  without fonts.
- Each PDF is made in its own process (`src/accounts/makePdf.mjs`), because some rare letter mixes crash Typst. The student
  is then told to take the JSON, and the log says `accounts: the PDF process failed`. One such line is odd input; one for
  every PDF means the process cannot start.
- After the first deployment, download one PDF there. It needs that script, a 50 MB library and the fonts inside the
  function (`next.config.mjs`), and Vercel's limit is 250 MB.

## Scheduled jobs

`vercel.json` lists them, in Irish time. Vercel sends `CRON_SECRET` (random, 16 characters or more, set in the Vercel
project); without it every run answers 401 and nothing is deleted or sent. A changed secret counts only after a new
deployment. On preview branches schedules are off until someone turns them on.

- `clear-old-logs`, daily 03:00: form counters older than a day, sign-in log older than the retention setting.
- `unconfirmed-accounts`, daily 03:30: students who never confirmed their email within the retention setting.
- `overdue-facts-email`, Monday 08:00: published facts past their review date, to every active Editor (to Admins if
  there is none). Nothing overdue, no email.
- `run-queued-jobs`, every 5 minutes: tries failed jobs again, up to 2 more times.

To start one by hand: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/jobs/clear-old-logs`.
A job that failed for good stays in the table `payload_jobs` with its error. Vercel does not retry a missed run: a
missed clean-up is caught the next night, a missed Monday email has to be started by hand.

## Not set up yet

- Supabase project `iec-preview`: waiting for the Supabase plan decision (Q-035).
- Vercel project `iec` and the deployed skeleton: waits for the database.
- Sentry project `iec`.
