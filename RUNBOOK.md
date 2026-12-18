# Runbook

How to run and fix the IEC platform. Started in M0; each milestone adds its part.

## Local setup

See `CLAUDE.md`, Commands.

## CI

`.github/workflows/checks.yml` runs two jobs on every pull request. Both are required on `main`:
- `lint`: `npm audit --audit-level=high`, ESLint, `tsc`, `next build`.
- `test`: migrations on a throwaway Supabase-image Postgres, a missing-migration check, then all tests.

Pull requests merge by squash, automatically once both are green (D-176).

## After the first preview, and after each upgrade of Next or Payload

Check that pages and API routes share one copy of Payload (`serverExternalPackages` in `next.config.mjs`). No test can see
this: it shows only in a built site, and only when a page was opened before the first API call. Do it in both orders, each
on a fresh start (locally `npm run build && npx next start -p 3105` with `SITE_URL=http://localhost:3105`; on Vercel right
after a deployment):

1. Page first: open `/courses`, then run the command. 2. Restart. API first: run the command, open `/courses`, run it again.

```
curl -s -X POST $SITE_URL/api/accounts/sign-up -H 'content-type: application/json' -H "origin: $SITE_URL" -d '{"email":"x"}'
```

Every answer must have `"name":"ValidationError"` and a `data.errors` list with a message for each field. An answer with
only `"The following fields are invalid: ..."` means two copies: forms no longer show which field is wrong.

An address of an account can hold a one-time token, so also the redirect that drops a last slash must not be kept,
indexed or passed on:

```
curl -si "$SITE_URL/account/confirm/?token=abc" | grep -iE '^(HTTP|location|cache-control|x-robots-tag|referrer-policy)'
```

Expect 308, `private, no-store`, `noindex`, `no-referrer`, and a `location` of `/account/confirm?token=abc`, alone or after
our own address. Any other host there is wrong.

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
- `scan-check`, every 2 minutes: reads GuardDuty's tag on each new student document. Clean (and really a PDF of the size
  sent): it can be opened. Infected, not readable or not a PDF: the file is deleted and the student sees "please upload
  again". The run fails (so Vercel shows it) while any file has waited more than 30 minutes for its scan.
- `orphan-files`, daily 04:30: deletes files under `docs/` older than a day that no row points to (an upload that was
  refused or given up, or a delete whose storage call failed).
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

## Student documents

Off until the bucket exists: with any of the four `DOCS_S3_*` settings missing, the documents page says uploading is not
open, every upload step answers 503, no file is served, and nothing is written anywhere (`src/documents/storage.ts`).
To switch on, in Vercel (production only) set:

- `DOCS_S3_BUCKET`, `DOCS_S3_REGION` (`eu-west-1`), `DOCS_S3_ACCESS_KEY_ID`, `DOCS_S3_SECRET_ACCESS_KEY`: an IAM user of
  IEC's own, used for nothing else, allowed only `s3:PutObject`, `s3:GetObject`, `s3:GetObjectTagging`,
  `s3:DeleteObject` and `s3:ListBucket` on this bucket. `DOCS_S3_ENDPOINT` is for tests only and is refused unless it
  is this machine.
- The bucket: private (Block Public Access on), versioning off (no backups of papers, M8 brief), default encryption on,
  GuardDuty Malware Protection for S3 on with tagging on. A bucket policy that refuses `s3:GetObject` unless the tag
  `GuardDutyMalwareScanStatus` is `NO_THREATS_FOUND` (the scan role excepted), so a file is never served before its scan,
  even if the app were wrong. CORS: `PUT` from the site's own address only, headers `content-type`, `content-length`,
  `if-none-match`.
- Then redeploy, upload one PDF as a test student, wait for `scan-check`, open it, and look for the line in
  `/admin/document-log`.

Who: the student their own files; Advisers and Admins with 2-step every student's; nobody else. A student deletes a file
until the application is sent; after that only staff. Every upload, opening and delete is in `/admin/document-log`
(Admin with 2-step), kept as long as the file; the delete line for the sign-in log period. Papers go 12 months after an
application closes (M11). To try it locally: `node test/fakeS3.ts 9090` and the four settings plus
`DOCS_S3_ENDPOINT=http://127.0.0.1:9090` in `.env.local`; the fake marks nothing clean by itself.

## First data load

For the **first** load only. Once the data is in, staff edit in `/admin`; do not use this again to change it. A partner or web address name that staff changed makes a **double** on a rerun, because rows are found by the name (partner by the web address made from its name, course by partner and title, offering by course, campus and intake).

Loads partners, campuses, courses and offerings from four CSV files (`partners.csv`, `campuses.csv`, `courses.csv`, `offerings.csv`) with the fixed headings of the sheet in doc 06 section 7. `test/sheet/` holds a fake example. Save each as "CSV UTF-8". Run by hand, never by a job:

```
npm run load -- <folder>                    # dry run (the default): checks everything, writes nothing
npm run load -- <folder> --write            # loads as drafts
npm run load -- <folder> --write --publish  # loads and publishes
```

- Only `--write` writes. `--publish` without `--write` is still a dry run (and says so; it shows what publishing would do). Unknown flags and more than one folder are refused. Exit code 0 only if nothing was skipped or failed; 1 for a problem; 2 for a bad command.
- It goes through Payload, so hooks and versions run. One transaction per partner: a problem in a partner's rows skips that partner and loads nothing of it; the others still load. A problem that cannot be tied to one listed partner (a missing file or heading, a quote that is not closed, a row with the wrong number of cells, a child row whose partner name is blank, mistyped or a formula) stops the **whole** load. A dry run does the same work and rolls it back.
- The report names file, **spreadsheet row** and column. The row is the number your spreadsheet shows: the heading is row 1, blank rows count, and a line break inside a quoted cell does not start a new row.
- Rows already there are changed only where a cell differs. The report (dry run too) lists each change as `CHANGE <file> row <n> (<name>): <field> "old" -> "new"`. A blank cell never clears a stored value (`KEPT ...`). With `--publish` it also lists every record whose pending unpublished draft would go live (`GOES LIVE ...`), including drafts staff saved. Without `--publish` a rerun only writes drafts and never changes what the public sees.
- Dates are `YYYY-MM-DD`, euro as `12500` or `12500.50`, links `https://` only. A text cell starting with `= + - @` is refused (it would run as a formula in a spreadsheet program).
- Blanks. Without `--publish`, a blank subject, duration, mode, visa list status or application deadline loads as a draft and the report lists it (`BLANK ...`); a blank list name is listed only when the visa list status is "on list". With `--publish` each of these is a problem and that partner is skipped. Blank cells in the partner (logo file name) and campus (city, county, address) columns, and the EU fee, never stop publishing; the campus and partner ones are listed as `BLANK`.
- A cell may not hold a line break (only the address may), nor invisible, direction or control characters or the replacement mark. The same heading twice is a problem. Anything printed in the report that came from the sheet or the database has such characters shown as `¶`.
- It prints the database host, port and name as the database driver resolves them (address, `?host=`, `PG*` variables), never the password, and refuses any host that is not this computer unless `--allow-remote` is given. An address it cannot read cleanly (for example a `/` or `#` in the password that is not percent-encoded) is refused and none of it is printed.
- The "logo file name" column is read and checked but not loaded: upload logos in `/admin`.
- Rows go in through the Payload local API with access checks off (an operator tool). Run it only against the database you mean.
- The public site sees a load at once: a database trigger raises the site version when the load commits. A dry run, or a partner that fails, commits nothing and raises nothing.
- The trigger does **not** fire for `TRUNCATE`, for a load made with `session_replication_role = replica`, or after restoring an older backup. After any of those, raise the number by hand:
  `INSERT INTO site_version (id, n) VALUES (1, (extract(epoch FROM clock_timestamp()) * 1000)::bigint) ON CONFLICT (id) DO UPDATE SET n = GREATEST(site_version.n + 1, EXCLUDED.n);`
- Do not copy rows with raw SQL: `partners`, `courses`, `scholarships` and `guide_pages` have a generated `search` column that a copy must leave out.

## Not set up yet

- Supabase project `iec-preview`: waiting for the Supabase plan decision (Q-035).
- Vercel project `iec` and the deployed skeleton: waits for the database.
- Sentry project `iec`.
