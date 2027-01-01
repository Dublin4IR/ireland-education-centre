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

Two more that no test can see:

- **Back in `/admin`** (`src/components/BackAgain.tsx` stands on the order in which Next and our code hear of it): type in an entry,
  press Back, "Stay on this page": the text is still there. Back again, "Leave anyway": the list opens. Once each in Chrome, Firefox and Safari.
- **A logo on Vercel** (`src/collections/Media.ts` compares the whole address): with one published college that has a logo and a
  permission date, `curl -s -o /dev/null -w '%{http_code}\n' $SITE_URL/api/media/file/<file name>` (a GET, not `-I`). A 404 means
  that the right address is refused. Repair that before any logo goes on the site.

The staff forms lean on how Payload fills a form (`src/components/OpenedVersion.tsx`, `KeepUnsaved.tsx`), which only a browser
shows. Open one college in two windows and type a name in the first; save another website in the second, then save in the
first. It must say "This was changed by someone else since you opened it" and keep the name, and its button must stay usable.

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
- **Letting somebody back in:** on their page, clear "Deactivated At", press "Change Password" and set a new password, all in one save. Without a new password, or with the present one, the save is refused. Pass the password on as below. The person signs in with it and sets up 2-step again.
- **Lost phone:** another Admin presses "Reset 2-step login" on the person's page (or `POST /api/users/<id>/reset-2fa`). This ends their sessions, their 2-step code, their password and any reset link, and shows a new password **once**: nothing keeps it, so write it down before closing. If it is lost, reset again. Nobody can reset themselves.
- **Passing a password on:** in person, or by phone on a number you already know. Not by email: whoever reads that mailbox could then sign in and set up 2-step on their own phone. Be sure it is really that person who asks.
- **One's own password or email** needs the current password, in the box "Current password" on one's own page, for Admins too. Wrong ones count with the wrong sign-ins: 20 lock the account for 10 minutes. The sign-in page does not say that an account is locked. Another Admin can end a lock with "Force Unlock", also the 10 minutes after 5 wrong 2-step codes; a new password from an Admin ends only the lock of the password. Both, and "Reset 2-step login", also end that person's used up tries of the hour (see "Limits per hour"), from every address. On one's own page "Force Unlock" is refused. Who forgot it uses "Forgot password" on the sign-in page. An Admin changes a colleague's without it, for one person at a time. A new email address ends any reset link sent before.
- **What is logged:** in the table `totp_reset_log`, one row for each thing an Admin changed on a colleague's login: `user_id` (whose), `reset_by` (the Admin), `at`, and `action`: `code` (2-step), `password`, `email`, or `created` (the Admin made this person). A reset writes `code` and `password`; switching off writes `code` if the person had 2-step; letting back in writes `password`. One's own changes are not logged. An Admin reads the newest 100 on `/admin/sign-in-log`.
- **Last resort, by hand in SQL:** a trigger refuses direct changes to `role`, `deactivated_at` and `totp_secret`. Inside one transaction, run `SET LOCAL iec.staff_change = 'on';` before the `UPDATE`.
- **A login fails once with "Something went wrong"** while an Admin is changing that person: the same trigger stopped Payload from writing back an old copy of the row. Signing in again works.
- **Who signed in:** `/admin/sign-in-log` (Admin with 2-step) shows the newest 200 sign-ins, right and wrong, with a filter for the wrong ones. Many wrong ones on one colleague may be somebody guessing the password. Staff show by email, students and company people only as an account; an address that nobody has is not kept. Lines go after the sign-in log period.
- **2-step codes:** after the release that ties 2-step to one session, everybody enters a code once more. A code works once: for a second sign-in, wait for the next one. After 10 wrong codes for one person from one address, or 50 wrong codes and passwords together from there (one office), codes from that address answer "Too many tries" until the next clock hour, or until another Admin presses "Force Unlock" (that does not end the 50 of the office).

## Student accounts

Vercel settings the code depends on:
- `SITE_URL`: the site's own https address. Links in emails use it; a deployment without it does not start.
- "Enable access to System Environment Variables" ticked. The code reads `VERCEL` to know that it may trust Vercel's
  visitor address header. Without it all visitors share one form allowance, and the log says
  `form limit: no visitor address`.

After the first deployment, check that a visitor cannot choose their own address: send 11 sign-up requests with a
different made-up `x-vercel-forwarded-for` each time. The 11th must answer 429.

Forms that take an email (sign-up, resend, forgot password, change email) answer first and work after. If someone says
no email came, see "Email" below; `work after the answer failed` in the log means that the work before the email failed.

The staff "Forgot password" screen says "If this address belongs to a staff member, an email is on its way" whoever asks: at most
one goes out per person per 15 seconds and 5 an hour, and after 10 tries in an hour from one address (one office) none does until
the next hour. An Admin can set a new password on the person's page.

When an Admin changes a colleague's email, password or 2-step login, that colleague gets an email. For a new email address the old
one gets it too: tried 3 times, then lost with one line `an email was given up` in the log. Somebody who is
switched off gets it too, so that nobody takes over a login unseen; switching off alone tells nobody.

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

**A wrong date of birth:** an Adviser and an Admin see it on the page of each sent application, to check against the passport. An
Admin corrects it there ("Correct the date", one date for all applications of that student). The History of that application then
says who did it and when, never the date. The student gets no email. Before an application is sent nobody can correct it. A date
that makes the student younger than 18 is refused: IEC cannot keep that account, so ask the owner, then use `/admin/leads-privacy`.

## Email

Every email goes through `mail()` in `src/email/mail.ts`, by Resend, from `info@mail.irelandeducation.ie`; answers go to
`info@irelandeducation.ie`. Resend's free plan sends 100 emails a day (each recipient counts, the day is UTC) and 3,000 a month.

- **To switch on:** the domain is verified at Resend. At least one Admin has a real address and 2-step. Made-up staff
  (`...@example.com`) are switched off: the site sends nothing to such addresses, so while they are the only Advisers nobody hears of
  a new message. Then `RESEND_API_KEY` (a key with "Sending access" for this one domain) and `SALES_ALERT_EMAIL` in Vercel,
  **Production only**, because previews use the same database, and a new deployment. Ask for a new password for an account of your
  own and see that the email arrives.
- **What wakes up with it:** the nightly job `unused-accounts` starts to warn people who have not signed in for a long time (24
  months, in the retention settings) and deletes them after the date in the warning. Only a warning that the service took counts: when it
  refuses, nobody is marked and nobody is deleted, and the next night tries again. Look at the setting before the switch-on.
- **To switch off:** take `RESEND_API_KEY` out and deploy again. What waits goes on waiting, up to 48 hours. New emails are not
  kept: Sales reads "Nothing was sent", but a sign-up still says "check your email". Going back to a version of the code from before
  `mail()` loses what waits.
- **What waits:** an email that the service did not take waits in `payload_jobs` as its kind and record ids, never with an address or a
  link, and goes out by itself, ten every five minutes and the newest first: after 5, 10, 20, 40, then every 60 minutes, or at 00:05 UTC when the limit of the day is reached. It
  is read again each time, so nothing goes out that is no longer true. It ends with its link (1 hour for a password, 7 days for an
  invite), at the start of a consultation, otherwise after 48 hours (23 when a try got no answer, or somebody could get it twice). To see what waits:
  `SELECT input->'kept'->>'kind' AS kind, count(*), min(wait_until) FROM payload_jobs WHERE task_slug = 'send-email' GROUP BY 1;`
- **Lines in the log** (they reach Sentry too, never with an address):
  - `most emails of today are used`: 70 of the 100, once a day.
  - `the email service refuses this site`: the key, the domain or the sender is wrong. Everything waits. Put it right within 48 hours.
  - `an email was given up`: this one is not sent any more. `too late` means its time ran out.
- **At the limit:** from the 81st email of a day these wait until after midnight: "something changed", new message, new application
  and news sign-up. Passwords, invites, consultations and the alert about a new quote still go at once, until the 100 are used; then all wait,
  and a password link that is over by then has to be asked for again. There is nothing to do on one busy day. If the 70 line comes often, take a
  paid plan: Resend then no longer says how many are used, and nothing waits. On the day of that change, let everything go with
  `DELETE FROM form_rate WHERE key_hash = 'emails today';` and `UPDATE payload_jobs SET wait_until = now() WHERE task_slug = 'send-email';`
- **After a change of `PAYLOAD_SECRET`:** send the invites that were still waiting again ("send a new link"), because their links are made from
  it and the waiting email would carry one that does not work. The same for a change of address and a news sign-up that waited: the person asks again.
  Links that were sent before go on working.
- **Once a week, and whenever somebody says "no email came":** look at the bounces and at the list of suppressions in Resend. After one hard
  bounce or one click on "spam" Resend skips that address for good, also for a new password, and the site believes it was sent. Take the
  address off that list when the person says that it is right. Above 4% bounces Resend may pause the account.

## Consultations and messages

Advisers and Admins work at `/admin/collections/consultation-slots` and `/admin/collections/messages`.

- **Open times:** a date, a start, an end (Irish time) and one Google Meet link. The server makes one time per 30 minutes.
  Only the link of one meeting is taken (`https://meet.google.com/abc-defg-hij`): in Google Meet, New meeting, Create a
  meeting for later, copy the link. `/new` and `/landing` are refused. Links stored before 30 Dec 2026 stay.
  They share the link, so let students in one by one. To correct a time that nobody booked, withdraw it and open it again;
  the same link is fine until the first meeting with it starts.
- **Each block needs a new Meet link.** From the start of a meeting the site refuses its link for new times, whoever opens
  them. Times that are open already keep it, also when two blocks were opened with one link before the first meeting.
- **A cancelled booking closes its time**, whoever cancels it, also when the student's account is deleted. The student has had
  the Meet link, so nobody else gets that time, and the site refuses the link from then on. To offer the time again, open
  it again with a new Meet link. Other times of the same block keep the link they share.
- **A booked time that gets a new link** (another Adviser, or the same one) works the same way: the site refuses the old link
  from then on. In the table that is one extra closed row with the time and the old link, and no Adviser or student.
- **Book or cancel for a student** who phones or writes: under a free time, with the exact email address of their account,
  or from their message thread. The same limits count as for the student. Both the student and the Adviser get an email.
  The page then says which staff member booked it; who cancelled is not recorded. 30 booking tries an hour per staff member.
- **Someone leaves:** their page refuses "Deactivated At", or a role other than Adviser or Admin, while they have booked
  times to come: they are all under "Booked" on the Consultations page. An Admin first gives each one to another Adviser, always with a new Meet link, because the
  one who leaves knows the old one (the student gets an email to use the new link), or withdraws it, which emails the student. Their free times are deleted with the change.
- **The inbox is shared.** Opening a thread does not mark it as read: answer it or press "Mark as read", so an Admin who
  only looks does not hide it from the Advisers. A message that came in while you wrote stays unread.
- **Emails** hold the time at most, never the Meet link or the message. A student's message emails every active Adviser
  (the Admins if there is none), at most once per student per clock hour while messages wait.
- **Limits:** 5 booking tries and 30 messages an hour per student (cancelling is never refused), 5,000 characters a message.

## Limits per hour

By clock hour, counted in the table `form_rate` (a keyed hash, never the address). Over a limit the answer is 429, except for `/go/`.

| What | Limit |
|---|---|
| Upload links for student documents | 60 per person |
| Search, the page and `/api/search` together | 120 per visitor |
| `/go/` clicks that are counted | 20 per visitor and link; after that it still forwards, uncounted |
| Emails that one visitor sets off: sign-up, "send again", both "forgot password" and news together | 10 per visitor |
| Wrong sign-ins (students, company people and staff together) | 10 on one account and 50 in all, per visitor |

Apart from the hour, an account locks for 10 minutes after 20 wrong tries, from wherever they come (2-step codes: after 5).

- **If the visitor's address header is missing, everybody shares one allowance:** 50 wrong sign-ins by anybody then stop all
  sign-ins, staff too, until the hour ends.
- **To see it:** the log says `form limit: no visitor address` (see "Student accounts" for the setting that causes it), and
  `SELECT * FROM form_rate WHERE hour = date_trunc('hour', now()) ORDER BY count DESC LIMIT 10;` shows the highest counts.
- **To clear it:** `DELETE FROM form_rate;` in the Supabase SQL editor. It sets every limit in the table back to 0, and does
  not unlock an account. It also forgets how many emails were sent today, until the next one is sent (see "Email"). For one staff member: "Force Unlock" on their page ends both the 10 and the lock, not the 50.

## No free connection

`timeout exceeded when trying to connect` in the log: all 10 database connections were busy for 25 seconds, so that request
got an error. Now and then in a rush: try again. If it keeps coming, redeploy to clear it, then look for a slow query, or
for code that asks the database without `req` inside a save (that takes a second connection). A sign-in can wait twice, 50
seconds. Emails promised in that time can be lost (`work after the answer failed`, or `an email was given up`): ask the person to try again.

## The limit for one query

On the live database one statement may run 15 seconds, also while it waits for a lock; then it ends with `canceling statement due to
statement timeout`. It is a setting of the role `postgres`, not of our code, so a laptop and GitHub do not have it. It counts for
migrations and the SQL editor too; the monthly copy switches it off for itself.

- **To switch on:** `ALTER ROLE postgres SET statement_timeout = '15s';` New connections have it.
- **To look:** `SELECT rolconfig FROM pg_roles WHERE rolname = 'postgres';` and, through the address the site uses, `SHOW statement_timeout;`
  (without the setting: `2min`, Supabase's own).
- **To undo:** `ALTER ROLE postgres RESET statement_timeout;` If honest queries get cut off, set a higher number instead.
- **After a restore** into another project, set it again there.

## Error reports

When a page, an API request or a scheduled job fails, the server sends one short report to the Sentry project `iec`. Nothing
runs in the visitor's browser. A report holds the kind of error, its code, the place in the code and the page's pattern
(`/courses/[partner]/[course]`) or the job's name. It never holds the address, the query, cookies or the error's own text, which
can quote a person: read that in the Vercel logs at the same time.

- **To switch on:** in Sentry open project `iec`, Settings, Client Keys, copy the DSN. Add it in Vercel as `SENTRY_DSN`,
  Production only, and redeploy. Without it nothing is sent. To switch off, remove it and redeploy.
- **Not reported:** answers that are the caller's own mistake, such as a wrong password or a page that is not there.
- **Counts are too low on purpose:** the same error is sent once an hour from each server, because the free plan stops at
  5,000 a month. The first one is always sent.
- **Which line was it?** A place such as `.next/server/chunks/ssr/_1act3eokgkkp6._.js:10:82542` is built code. Check out the
  commit named as the report's release, run `npm ci` and `npm run build`, then
  `node scripts/place.ts .next/server/chunks/ssr/_1act3eokgkkp6._.js:10:82542`. It works for places in the Vercel logs too.
- **After a deploy** an old error can come back as a new issue, because the built file names have changed.
- **`error report: ...` in the Vercel logs** means a report did not get to Sentry. The site itself is not affected.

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
  keeps the account. **Without an email service it warns nobody and deletes nobody** (a line in the log says so); see "Email".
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
- `scan-check`, every 2 minutes: reads GuardDuty's tag on up to 100 waiting student documents, new ones first. Clean (and
  really a PDF of the size sent): it can be opened. Infected, not readable, not a PDF, or still without an answer 24 hours
  after the upload: the file is deleted and the student sees "please upload again". When storage gives an error on a file,
  that file waits for the next run, however old it is, and the others go on. The run fails (so Vercel shows it) while any
  file has waited more than 30 minutes for its scan, or when storage gave an error; the message has the counts and the kind
  of error, no names. If the scanner is down, mend it within 24 hours, or the waiting files are deleted.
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
- **A company and its people:** Companies, then the company, shows who joined, which invites wait, its quotes, and "no company admin"
  when that is so. Sales and Admins (2-step) invite there, send a new link or withdraw an invite. A second quote of a company we
  have is linked on the quote's own page. The names offered there are a hint: anybody can type any name into the quote form, so phone
  first when unsure. From then on the company's admins read that quote with its status and note.
- **Take somebody out of a company:** only an Admin with 2-step, also the last company admin; Sales cannot. Phone the company first: we
  cannot know who is right inside it. The question says how many old requests are deleted the next night (only when nobody else has
  joined) and which invites still wait: withdraw those that should not work. The log has one line `an Admin took somebody out of a
  company`, with ids only. To bring somebody back, invite the address again on the same page.
- **A company without a company admin:** Sales or an Admin (2-step) presses "Make company admin" beside a member who has joined, on
  the company's page. The button is there only while the company has no company admin. Phone the company first: we cannot know who is
  right inside it. The log has one line `Sales or an Admin made a member the company admin`, with ids only. Any other change of role is
  the company admin's own.
- Counts: `/admin/counts` (Admin, Adviser, Editor, Sales with 2-step): quotes, sign-ups, clicks, accounts and applications.
- Course links: publishing a course (in `/admin` or with the loader's `--publish`) makes its counted link `/go/...` in Short Links if it has
  none, and the course button uses it. It goes to the official address on the course. A course published before this rule gets
  its link the next time it is published in `/admin`; the loader skips a course with no change.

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
until the application is sent; after that only staff, with "Delete this file" on the file's page. The site does not tell the
student: write to them why. A person whose link does not open lands on the documents list with one
sentence, or on the sign-in page; a program gets JSON. Every upload, opening and delete is in `/admin/document-log`
(Admin with 2-step). A student's own lines are kept as long as the file. The lines of staff stay when the file is deleted,
without its name, and end together with the delete line: the sign-in log period (12 months) after the delete, not after
the opening. Papers go 12 months after an application closes (M11). To try it locally:
`node test/fakeS3.ts 9090` and the four settings plus `DOCS_S3_ENDPOINT=http://127.0.0.1:9090` in `.env.local`; the fake
marks nothing clean by itself.

## Images (logos)

Partner logos uploaded in `/admin` are kept in a private Supabase Storage bucket and served from our own address,
`/api/media/file/<name>`. A picture cannot be put into the text of a page: nobody has asked for that yet. On Vercel, until the five settings below are there, uploading an image answers "not set
up". A laptop without them keeps images on its own disk. Supabase and Vercel facts below were read on their sites on
23 December 2026.

To switch on, once, in this order:

1. **Migration first.** From a checkout of the branch that holds this code (from `main` it finds nothing to do), run
   `npm run migrate` against the live database: set `DATABASE_URL` as in step 6 of "Restore test" (typed without echo),
   with the live address, then `unset DATABASE_URL`. Do it **before** auto-merge is switched on for the pull request, which
   merges by itself once its checks are green. The new code without the migration breaks the partner pages, while the
   present site works on the migrated database (both tried on 23 December 2026).
2. **Bucket.** In the IEC Supabase project (region `eu-central-1`): Storage, "New bucket". Private (public off, which is
   the default), file size limit 4 MB, allowed types `image/png`, `image/jpeg`, `image/webp`. Add **no** access policies
   (supabase.com/docs/guides/storage/buckets/fundamentals and .../creating-buckets). The dashboard counts 4 MB as
   4 x 1024 x 1024 bytes, the same as the app (github.com/supabase/supabase, `StorageSettings.utils.ts`).
3. **Key.** In the project's Storage settings, make an S3 access key. Copy the access key ID, the secret, and the
   endpoint and region shown for S3. The endpoint looks like `https://<project ref>.storage.supabase.co/storage/v1/s3`
   (supabase.com/docs/guides/storage/s3/authentication).
4. **Vercel.** Add these five, environment **Production only**, type Secret (called Sensitive before;
   vercel.com/docs/environment-variables/sensitive-environment-variables): `MEDIA_S3_BUCKET`, `MEDIA_S3_REGION`,
   `MEDIA_S3_ENDPOINT`, `MEDIA_S3_ACCESS_KEY_ID`, `MEDIA_S3_SECRET_ACCESS_KEY`. Then redeploy: a deployment keeps the
   old values (vercel.com/docs/environment-variables).

Then check it:

1. In `/admin` (Editor or Admin with 2-step), upload a test logo. The file shows in the bucket in the Supabase dashboard.
   For step 2 it has to be the logo of a published partner with "Logo Permission On" set: signed out, any other image
   answers 404.
2. Signed out, ask for its address twice: `curl -s -D - -o /dev/null https://<site>/api/media/file/<name>`. Both answer
   200; the second should say `x-vercel-cache: HIT` (vercel.com/docs/headers/response-headers).
3. Redeploy and ask again: still 200. A new deployment starts with an empty cache for these, so this one comes from the
   bucket (vercel.com/docs/caching/cdn-cache/purge).
4. As an Admin, delete the test logo in `/admin`. The file must be gone from the bucket.

**To undo:** remove the five settings in Vercel and redeploy. Uploads are refused again. Partner pages still keep the
picture's place for images already uploaded, so **visitors see a broken picture** (opening one answers 500, which is not
cached). The files stay in the bucket, and show again when the settings are back. To remove it for good, delete the images
in `/admin` first, then the settings, the key and the bucket.

**To change the key:** make a new key in Supabase, put its two values in Vercel, redeploy, upload a test image, then delete
the old key in Supabase. If a key has leaked, delete it first: images stop working until the new one is deployed.

What to know:
- **Who can open an image.** Everybody: only the logo of a partner that is published, not archived and has "Logo Permission
  On" set. If several partners use one image, one that passes all three is enough. Admin and Editor with 2-step: every image.
  For anybody else, other staff included, any other image is a 404 and is in no list. So "the logo does not show" mostly
  means that the date is missing.
- **When a logo stops being public** (permission taken back, partner archived or unpublished) the partner pages change at
  once, but its address can still open for up to a day, from the cache. If it must go now, do as for a replaced image, below.
- **The key opens every bucket of that project and skips row access rules**
  (supabase.com/docs/guides/storage/s3/authentication). It is for the server only: never on Preview, never on a laptop,
  never in the repository. So previews show no uploaded images and refuse uploads.
- A replaced or deleted image can still open at its old address for up to a day, from the cache. The page changes at once.
  If it must go now, redeploy, or purge the cache: Vercel project, CDN, Caches, Purge cache, `*`
  (vercel.com/docs/caching/cdn-cache/purge). A browser that already has it may keep it for an hour.
- **If Supabase refuses a delete, the Admin still sees success.** The row is gone and the address answers 404 (after the
  cache), but the file stays in the bucket. Only a log line, `Storage failed: ...`, tells. Look for the file in the bucket
  and delete it there by hand.
- **If Supabase takes the request but does not answer, an upload fails after about 20 seconds**, and later when more than
  10 run at once (13 at once: up to 40 seconds). Visitors' pages then wait too, up to about 20 seconds; with more than 20
  uploads some requests fail (see "No free connection"). A new upload leaves no image row. Wait and try again, do not press Save
  repeatedly. After a failed replace the old image is normally still there; if Supabase had already removed it, visitors
  see a broken picture until the image is replaced again. A file that Supabase finished too late can stay in the bucket
  without a row.
- **Images are not backed up.** The monthly copy does not hold them, and Supabase's database backups do not include stored
  files (supabase.com/docs/guides/platform/backups). **Keep the original files**, to upload again if the bucket is lost.
- Free plan: 1 GB of file storage, 5 GB egress and 5 GB cached egress a month, 50 MB at most per file
  (supabase.com/pricing). Staying over a limit can get the project restricted, after a notice
  (supabase.com/docs/guides/platform/billing-faq); over the storage size, uploads and downloads then answer 402
  (supabase.com/docs/guides/platform/manage-your-usage/storage-size). A free project that is paused serves no images
  from the bucket.
- **`?something` after an image address** answers 404 to everybody but Admin and Editor (the thumbnails of `/admin` add a
  date), without asking Supabase. Each one is a new cache entry on Vercel (query strings are ignored for static files only,
  vercel.com/docs/caching/cdn-cache/purge), so before this about 1,280 such requests for a 4 MB image used up a month's
  free egress, which the database shares. Each still costs a run of our function. A rate limiting rule in Vercel's
  firewall on `/api/media/file/` would stop that too: it is on all plans, counts per source and per region, and Pro bills it
  by use at a regional price (vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting). **That rule is NOT set up yet.**

## What was on the site keeps its history

An entry that was on the site cannot be deleted, not even by an Admin. "Unpublish" on its page takes it off at once, whatever waits in an
unfinished draft, and that draft stays. "Unpublish" in a list goes back to the words that were on the site: an unfinished draft is then only
under "Versions".

- **To use its web address or step number again:** best, change the old entry instead of making a new one. Or free it: give the old entry
  another address, "Publish changes", then "Unpublish". It is on the site under the other address for that moment. "Save Draft" does not free it.
- **To erase something for good** (a person's name, somebody else's text), when the law asks for it. First in `/admin`: take it out of the
  entry and press "Publish changes", then "Unpublish" if the entry must go too. Then by hand in SQL, with the id from the page's address. The
  table is the kind in that address, with `_` for `-`, `_` before it and `_v` after it:
  `DELETE FROM _guide_pages_v WHERE parent_id = '<id>' AND latest IS NOT TRUE;`
  All older versions of this entry are gone then, and nothing brings them back. An entry that is off the site can after that also be deleted in
  `/admin`, but not a course or an intake, and nothing that is still in use. The monthly copies still hold the text until they are deleted
  ("Backups and the monthly copy").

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
   If this project is to become the live one, set the limit for one query again ("The limit for one query").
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

Set up: the Vercel project, the Supabase project (Free plan, see Backups) and the image bucket with its settings (live
since 23 December 2026, see "Images"). Not set up yet:
- Sentry: the code is there, `SENTRY_DSN` is not (see "Error reports"). The uptime check with `/api/health` is not built.
- Resend: the code is there, `RESEND_API_KEY` is not (see "Email"). Until then nothing is sent: the log has one line for each email, without address or subject.
