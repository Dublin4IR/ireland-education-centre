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
  counts only (no names or addresses). It is not retried by the queue, so there is one email a night.
- `delete-old-papers`, daily 03:11 (tier 1): papers, answers and notes of applications closed longer ago than the tier 1
  setting. Enrolment proof and the short record stay. An application that is open, or opened again, is not touched.
- `delete-old-cases`, daily 03:17 (tier 2): the short record, its history and enrolment proof, after the tier 2 setting, and
  only once tier 1 has done that application.
- `unused-accounts`, daily 03:23: students and company people who have not signed in for the unused-accounts setting get a
  warning email, and are deleted after the date in it. A sent application that is still open, or a consultation to come,
  keeps the account. **Without an email adapter it warns nobody and deletes nobody** (a line in the log says so).
- `empty-companies`, daily 03:27: a company with nobody in it and no open invite, for longer than the empty-companies
  setting. Its quote requests stay and follow the leads setting. The clock starts the first night the job sees it empty.
- **A stopped run.** The same cap holds for all five jobs above (warnings count too). Admin (with 2-step) opens "Stopped
  clean-ups" in `/admin`, checks the period, and types the number to allow the run once. It starts at once and never deletes
  more than that number: if more is due by then, it stops again. Who allowed it and when stays on that screen.
- One row that cannot be deleted is left whole, the others go on, and the run shows as failed. It is tried again the next night.
- **A run that Vercel cuts off** (after 300 seconds, its default; nothing in the code changes it) has done some rows and left
  the others whole; the old leads job, one transaction, has done none. Wait for the next night: it goes on with what is left.
  After a cut-off confirmed run the number is used up, so if more than the cap is still due, the next night stops again and
  shows the new number.
- **Making a period shorter** in the retention settings: the first save is refused and says how many rows the next run would
  delete; type that number under "Rows to delete" and save again. An older version with a shorter period cannot be restored.
- `scan-check`, every 2 minutes: reads GuardDuty's tag on each new student document. Clean (and really a PDF of the size
  sent): it can be opened. Infected, not readable or not a PDF: the file is deleted and the student sees "please upload
  again". The run fails (so Vercel shows it) while any file has waited more than 30 minutes for its scan.
- `orphan-files`, daily 04:30: deletes files under `docs/` older than a day that no row points to (an upload that was
  refused or given up, or a delete whose storage call failed).
- `run-queued-jobs`, every 5 minutes: tries failed jobs again, up to 2 more times.

**How much a clean-up removed:** search the Vercel logs for `clean-up finished`. Each run writes one line with the job and its
counts, also when they are 0, such as `clean-up finished: delete-old-papers {"papers":0}` (the leads job writes a second one, for
expired invites). No names or addresses. No line means the run was stopped or failed, and its
error line says why. The database keeps no count of a run that went well.

To start one by hand: `curl -X POST -H "Authorization: Bearer $CRON_SECRET" https://<site>/api/jobs/clear-old-logs`.
A job that failed for good stays in the table `payload_jobs` with its error. Vercel does not retry a missed run: a
missed clean-up is caught the next night, a missed Monday email has to be started by hand.

## Leads (quote requests and notify-me sign-ups)

- `SALES_ALERT_EMAIL`: where a new quote request is announced (a link to the staff list, no personal data in the mail).
  Unset: nothing is sent and a warning is logged, the request is still saved. Set it in Vercel and in `.env.local`.
- Privacy requests: Admin with 2-step opens `/admin/leads-privacy`, checks that the request came from the address, and
  finds, exports (JSON or PDF, without the papers) or deletes what is held for it. The screen says what goes and what stays.
  Short records of sent applications, and their enrolment proof (whoever uploaded it), cannot be deleted there: they stay until tier 2.
  Give each request a number first, such as `REQ-014`, in IEC's own register beside the request email: an export or a delete
  needs it, and it is the only link back to the request. Every export and delete is a row in the table `privacy_log`, listed on
  the same screen (the newest 50): when, which Admin, the reference, the account id, never a name or an address. Nothing changes
  or deletes a row; how long rows are kept is not decided yet.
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

## Backups and the monthly copy

Supabase stays on the **Free plan**, also for production, until the load needs Pro (owner, 18 Dec 2026). Free has **no
daily backups**, so the monthly copy below is the **only backup**: after a total loss, up to a month of changes is gone. A
free project also pauses when it has been idle for a week (doc 08 section 3); a paused project does not answer, so unpause
it in the Supabase dashboard before copying from it. Pro, with daily backups, is a decision for when the load needs it.

**Once a month** (put it on the monthly checklist; doc 06 11.6), on the Builder's machine. It needs the Supabase CLI (which
needs Docker), `gpg` and `sha256sum` (and `psql` for the restore test below), and the database address from the Supabase dashboard (the session pooler, or the
direct connection if your network has IPv6). Percent-encode the password in it: `/`, `?` and `#` **must** be encoded (`%2F`, `%3F`, `%23`; the script refuses the
address without showing it otherwise), and so should `@` (`%40`), `:` (`%3A`) and `%` (`%25`).

Keep the address in a file only you can read, so the password is on no command line and in no shell history:

```
umask 077; read -rs -p 'Address: ' a && printf '%s\n' "$a" > ~/.iec-db-address; unset a    # once; type the address (typing is hidden)
scripts/monthly-copy.sh --db-url-file ~/.iec-db-address
```

The address looks like `postgres://USER:PASSWORD@HOST:5432/postgres`. The copies go to `~/iec-copy-DATE` unless you give
`--out DIR`. Instead of the file, `--db-url -` asks for the address at a silent prompt. `--db-url URL` works too, but it
puts the password in your shell history and the process list, and the script warns about it. Delete the address file when
you no longer need it.

- It runs the three `supabase db dump` commands of doc 07 9.2: `--role-only`, the schema (the default), and `--data-only
  --use-copy`. The default dump has no data, so a data file with no rows is refused.
- **Encryption is `gpg --symmetric` with AES-256.** `gpg` is on any normal Linux machine and, unlike `openssl enc`, checks
  that the file was not changed. The key is asked for twice (16 characters or more), or read from `--passphrase-file`. The
  Admin and the Builder both hold it; it is never in Drive, in the repository or beside the copies.
- It decrypts each file again and compares it with the dump, deletes the plain files, and prints a checklist: file sizes,
  the rows in the data file, and what is left to do by hand.
- **You upload the three `.gpg` files** to the team's backup folder in Google Drive (folder still to be confirmed), keep
  the last 3 copies, delete the older ones, and delete the local folder. The copy holds student records.
- It refuses to run without an address: no environment variable or `.env` file is read, so it never copies a database you
  did not name. Only `HOST:PORT/NAME` of the address is ever printed, and only after a strict check; an address that fails
  the check is refused without showing any of it. What the CLI says is cleaned of the address and password.
- **What cannot be avoided:** the Supabase CLI receives the address on its own command line (`--db-url`), so another user
  of the same computer could see the password in the process list while it runs. Run it on your own machine.
- The key goes to gpg through a pipe, never a file or a command line. The plain dumps are written to memory-backed storage
  (`$XDG_RUNTIME_DIR` or `/dev/shm`) unless you set `TMPDIR` yourself, and are removed after encryption, or when it fails.
- The Supabase CLI calls the flag `--db-url` in the version doc 07 names. Newer versions call it `--remote` and mark
  `--db-url` as deprecated; if it stops working, change the line `DB_FLAG=--db-url` in `scripts/monthly-copy.sh`, the only place.
- `test/unit.monthlyCopy.test.ts` and `test/integration.monthlyCopy.test.ts` run the script with a fake `supabase`. Nothing
  tests it against Supabase.

### Restore test (every quarter, and before Part A opens)

A copy nobody has restored is a hope. Do this with the **newest** copy. Never restore into the live project (the one free Supabase
project, used as production until the load needs Pro): the restore goes into a second, throwaway free project. The test project holds real student data for a few hours, so do it the same day and
delete it at the end. Needs `psql` (the PostgreSQL client) on your machine. First run on 21 December 2026, into
a throwaway local Supabase database of the same version (17.12), not yet into a hosted project: with
the extra file of step 4, every row, index and access lock of our own tables came back (the empty `auth` and `storage` tables were skipped).

1. **Check there is room.** In the Supabase dashboard, create a new project `iec-restore-test` in the same region as the
   live one, on the Free plan. If the dashboard says no free project is left, stop and ask the Admin: do not pause or
   delete another project to make room. Note its database address
   **without the password** (`postgres://postgres.PROJECT@HOST:5432/postgres`, same kind as for the copy). Never put the
   password in a `psql` command: `psql` asks for it, or reads it from a `PGPASSFILE` that only you can read.
2. **Before restoring, note the live counts** to compare with. On the live database, read only (`psql 'LIVE_ADDRESS_WITHOUT_PASSWORD'`, then paste the query; it asks for the password):
   `select 'partners', count(*) from partners union all select 'courses', count(*) from courses union all select 'offerings', count(*) from offerings union all select 'accounts', count(*) from accounts union all select 'quote_requests', count(*) from quote_requests union all select 'signups', count(*) from signups union all select 'companies', count(*) from companies union all select 'company_members', count(*) from company_members union all select 'student_documents', count(*) from student_documents union all select 'document_access_log', count(*) from document_access_log;`
   Changes made since the copy will make the live numbers a little higher; they must never be lower.
3. **Decrypt** the three files into a new empty folder in memory-backed storage (`D="${XDG_RUNTIME_DIR:-/dev/shm}/restore"; mkdir -m 700 "$D"`;
   `gpg --output "$D/roles.sql" --decrypt iec-DATE-roles.sql.gpg`, the same for `schema` and `data`; gpg asks for the key).
4. **Make one more file first**, `no-public-rights.sql`, in the same folder, with these three lines. A new Supabase project
   gives its public roles rights on every new table, and the copy does not take them away, so without this file they come back:
   ```
   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated;
   ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated;
   ```
   Then **restore** all four into the test project, as the Supabase backup and restore guide does
   (supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore, read 18 Dec 2026):
   ```
   psql --single-transaction --variable ON_ERROR_STOP=1 --file no-public-rights.sql --file roles.sql --file schema.sql \
     --command 'SET session_replication_role = replica' --file data.sql --dbname 'TEST_PROJECT_ADDRESS_WITHOUT_PASSWORD'
   ```
   (run it inside that folder; `psql` asks for the password.)
   Any error stops it and leaves nothing half-restored. Note the error and fix the cause before trusting the copy.
5. **Count rows** in the test project with the query from step 2. Each number must be the same as the live one, or a
   little lower (changes since the copy explain the gap). A table with no rows where the live one has rows means the
   restore failed, whatever `psql` said. Then check the access locks; all three numbers must be 0:
   `select (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and not relrowsecurity) as tables_without_rls, (select count(*) from information_schema.role_table_grants where table_schema = 'public' and grantee in ('anon', 'authenticated')) as public_rights, (select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind = 'S' and (has_sequence_privilege('anon', oid, 'USAGE') or has_sequence_privilege('authenticated', oid, 'USAGE'))) as open_sequences;`
6. **Check the migrations came along:** with `DATABASE_URL` set to the test project (type it without echo: `read -rs DATABASE_URL; export DATABASE_URL`, so it is
   not in your history; it needs the password), `npx payload migrate:status` must list
   every migration of `src/migrations` as run, and `npx payload migrate` must have nothing to do.
7. **Check the site works** (doc 06 11.6): on your own machine, with `DATABASE_URL` set to the test project, any local
   `PAYLOAD_SECRET` and `SITE_URL=http://localhost:3105`, run `npm run build && npx next start -p 3105`, open `/courses`,
   `/universities` and a course page, and check the lists are not empty (unless they are empty on the live site too). Do not sign in as a student and do not run the
   scheduled jobs (they send emails); stop the server when done.
8. **Delete the project** in the dashboard, then the decrypted folder (`rm -rf` it) and any note holding its address. Write the date,
   the copy used and the result in the monthly checklist.

The copy holds the rows of `companies`, `company_members`, `student_documents` and `document_access_log`, but **not the
PDF files themselves**: they are in the storage bucket, not in Supabase. After a restore, a document row may point at a file
that is there (the bucket is untouched) or one that is not; nothing here checks the bucket. A lost bucket means students upload
again (doc 06 11.6).

If a step fails, the copy is not good: make a new one the same day and try again.

## Performance budgets (Part A)

Doc 06 section 10 sets the numbers. Each is a failing test, not a hope:

| Budget | Test |
|---|---|
| Course filter, up to 2,000 offerings: under 100 ms of database time, on its indexes | `test/perf.public.test.tsx` |
| Search: under 150 ms, on the full-text index | `test/perf.public.test.tsx` |
| `/go/` redirect: under 50 ms, on the slug index | `test/perf.public.test.tsx` |
| Overdue list and weekly email: under 100 ms, on the review date index | `test/perf.budgets.test.tsx` (the wall clock of a whole run, 2 s, is in `test/perf.jobs.test.ts`) |
| Every public page type, and the quote and notify-me pages: under 100 ms of database time and a count of pages read | `test/perf.budgets.test.tsx` |
| Quote request and notify-me sign-up: under half a second | `test/perf.leads.test.ts` |
| Home and course pages: 2.5 s Largest Contentful Paint on a mid-range phone on 4G (T1-01) | **no test**: it needs a real browser on a slow network and the designs. Measure it by hand on the preview before opening Part A |

The Part B budgets (document open, student home, slot booking) belong to their own tests.

## Not set up yet

Set up: the Vercel project and the Supabase project (Free plan, see Backups). Not set up yet:
- Sentry (errors and alerts).
- Resend (email: until then the confirmation and alert emails are only logged).
- File storage for student documents.
- The domain.
