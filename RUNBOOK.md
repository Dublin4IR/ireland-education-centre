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
no email came, look in the log for `work after the answer failed`.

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

## Consultations and messages

Advisers and Admins work at `/admin/collections/consultation-slots` and `/admin/collections/messages`.

- **Open times:** a date, a start, an end (Irish time) and one Google Meet link. The server makes one time per 30 minutes.
  They share the link, so let students in one by one. To correct a time, withdraw it and open it again.
- **Book or cancel for a student** who phones or writes: under a free time, with the exact email address of their account,
  or from their message thread. The same limits count as for the student. Both the student and the Adviser get an email.
  The page then says which staff member booked it; who cancelled is not recorded. 30 booking tries an hour per staff member.
- **Someone leaves:** their page refuses "Deactivated At", or a role other than Adviser or Admin, while they have booked
  times to come: they are all under "Booked" on the Consultations page. An Admin first gives each one to another Adviser, with a new Meet link if the old one stops working with
  their Google account, or withdraws it, which emails the student. Their free times are deleted with the change.
- **The inbox is shared.** Opening a thread does not mark it as read: answer it or press "Mark as read", so an Admin who
  only looks does not hide it from the Advisers. A message that came in while you wrote stays unread.
- **Emails** hold the time at most, never the Meet link or the message. A student's message emails every active Adviser
  (the Admins if there is none), at most once per student per clock hour while messages wait.
- **Limits:** 5 booking tries and 30 messages an hour per student (cancelling is never refused), 5,000 characters a message.

## Scheduled jobs

`vercel.json` lists them, in Irish time. Vercel sends `CRON_SECRET` (random, 16 characters or more, set in the Vercel
project); without it every run answers 401 and nothing is deleted or sent. A changed secret counts only after a new
deployment. On preview branches schedules are off until someone turns them on.

- `clear-old-logs`, daily 03:00: form counters older than a day, sign-in log older than the retention setting.
- `unconfirmed-accounts`, daily 03:30: students who never confirmed their email within the retention setting.
- `overdue-facts-email`, Monday 08:00: published facts past their review date, to every active Editor (to Admins if
  there is none). Nothing overdue, no email.
- `delete-old-leads`, daily 03:00: quote requests and notify-me sign-ups older than the leads retention setting (12
  months, at least 3). **Cap (doc 07 4.6 guard 3):** a run that would delete more than 50 rows or 10% of a table,
  whichever is larger, in either table, deletes nothing, fails (so Vercel shows it), and emails every active Admin the
  counts only (no names or addresses). It is not retried by the queue, so there is one email a night. Tomorrow's run looks
  again. Until M11 builds the screen to confirm a paused run, the way through is: check the retention setting, and if the
  run is right, have the engineer delete in batches. M11 also owns guard 2 (typing the number of rows when a period is
  lowered). Neither screen exists yet.
- `run-queued-jobs`, every 5 minutes: tries failed jobs again, up to 2 more times.

To start one by hand: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/jobs/clear-old-logs`.
A job that failed for good stays in the table `payload_jobs` with its error. Vercel does not retry a missed run: a
missed clean-up is caught the next night, a missed Monday email has to be started by hand.

## Leads (quote requests and notify-me sign-ups)

- `SALES_ALERT_EMAIL`: where a new quote request is announced (a link to the staff list, no personal data in the mail).
  Unset: nothing is sent and a warning is logged, the request is still saved. Set it in Vercel and in `.env.local`.
- Privacy requests from people with no account: Admin with 2-step opens `/admin/leads-privacy` (find, export, delete with
  a second step). M11 builds the screen for people with accounts.
- Counts: `/admin/counts` (Admin, Adviser, Editor, Sales with 2-step).

## Not set up yet

- Supabase project `iec-preview`: waiting for the Supabase plan decision (Q-035).
- Vercel project `iec` and the deployed skeleton: waits for the database.
- Sentry project `iec`.
