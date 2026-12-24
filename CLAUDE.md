# CLAUDE.md

Ireland Education Centre (IEC) platform: Next.js 16 + Payload 3.96 on Postgres (Supabase in the cloud).
Planning docs live outside this repo and never go into it (D-104).

## Commands

- `podman start iec-test-db` (first time: `podman run -d --name iec-test-db -e POSTGRES_PASSWORD=test -p 127.0.0.1:54330:5432 docker.io/supabase/postgres:17.11.0.018`)
- `cp .env.example .env`, then `npm ci`
- `npm run migrate`: apply migrations
- `npm run dev`: local app, admin at /admin
- `npm run lint`: ESLint (no warnings allowed) and `tsc`
- `npm test`: all tests (needs the database; makes its own `iec_test_0` to `iec_test_4` there, so one run at a time)
- A test run on another database needs `PAYLOAD_SECRET` and `DATABASE_URL` set in the same command (`PAYLOAD_SECRET=x DATABASE_URL=... npm test`): a shell may not keep them for the next one. Without `DATABASE_URL` the tests use `.env.example`, the shared database on 54330, and drop and remake `iec_test_*` there.
- `npm run build`
- After changing collections: `npx payload migrate:create <name>`, then `npx payload generate:types` and `npx payload generate:importmap`

## Rules

- Six checks on every change: lint and types, fakes for every outside service (the test setup refuses non-loopback connections), unit, integration against the real database, a measured performance budget, and security tests for every role.
- Timed tests (`test/perf.*`) reuse a database that earlier files have filled. Rows left there change query plans, and empty space left by deletes changes page counts. A file that measures public lists of facts should start with `TRUNCATE partners CASCADE`; one that commits thousands of rows should end with `VACUUM (FULL, ANALYZE)` on those tables. A pass of the file alone proves little: run the whole suite.
- G14: every collection sets every operation's access rule explicitly, starting from `denyAll` (`src/access.ts`). `test/security.g14.test.ts` holds the expected table; a new collection fails until it is added there.
- Every migration that creates a table ends with `await db.execute(lockdown)` (`src/db/lockdown.ts`); `test/security.rls.test.ts` fails otherwise.
- Staff `role`, `deactivated_at` and `totp_secret` change only through `src/staff/rules.ts`; a database trigger refuses other writes (`src/db/staffGuard.ts` says why).
- Payload writes whole login rows back from an old read; `src/db/staleWrites.ts` turns those writes into what the request really changed. After a Payload upgrade, run `test/security.stale.test.ts` first.
- Tables outside Payload's collections are declared in `src/db/tables.ts`. Login collections log sign-ins with `signInLog` (`src/signInLog.ts`).
- Applications: students write only through the endpoints in `src/collections/Applications.ts`, staff change only the status. Code that writes `applications` locks the `accounts` row first, then the application. The copied name and email follow the account by a database trigger (`src/db/applications.ts`).
- Student pages (`src/app/(frontend)/account/`) are never cached and read nothing of a person through `src/site/data.ts`: each page calls `student(path)` first and reads with `overrideAccess: false` and that user, or through an endpoint's own function. Forms go through `_lib/Form.tsx`, "return to" through `_lib/next.ts`, words into `_lib/text.ts`. A page never changes anything when it is opened (only the messages page marks as read). Links are plain `<a>`, so nothing personal stays in the browser's memory after signing out.
- `openapi.json` describes our endpoints and the Payload ones student pages use. Change it with the endpoint: `test/security.openapi.test.ts` fails on a missing route, and `test/openapi.ts` checks every answer that `api` and `Browser` get in any test.
- Personal data added anywhere joins both `src/accounts/deletePerson.ts` and `src/accounts/exportPerson.ts` (a new list also needs a section in `exportPdf.ts`); their security tests fail on a new column in the tables they know and on a new table linked to `accounts`, but not on a table tied to a person only by email or through another table: add that one to the tests by hand.
- Staff privacy screen (`/admin/leads-privacy`, Admin with 2-step): `src/leads/person.ts` finds, exports and deletes by one exact address, `/leads/privacy` handles quotes and sign-ups alone. The export goes through `exportPerson` with `BY_STAFF` in place of the password check; only that file may use it. A new column that holds an address fails `test/security.privacy.test.ts` until the screen covers it. Each action writes one log line with ids only; each export and delete also a row in `privacy_log` (`logPrivacy` in `src/leads/data.ts`), a delete in its own transaction, an export before the file goes out. Never a name, an address or a hash of one in that table.
- Security headers: the fixed ones in `next.config.mjs` (a rule there beats what an endpoint sets), the Content-Security-Policy with its nonce in `src/proxy.ts`. A new outside address that a page loads or calls must be added to that policy, and tests cannot see a refused script: try the page in a browser on `npm run build` and `npm start`, and read its console. HSTS comes from Vercel.
- Student documents (`src/collections/StudentDocuments.ts`): a file is opened only through `/api/student-documents/file/<name>`, after its scan says clean, and every opening is logged. Tests reach S3 only through `test/fakeS3.ts` (on in every test file by `test/setup.ts`); `test/security.documentsOff.test.ts` proves that with no settings nothing works and nothing is written.
- A hook never judges from `doc` (or `previousDoc`): the caller's `?select=` trims it, so a field can be missing. Use `data`, or read the stored row in the same transaction. Every global starts with `wholeDoc` (`src/globals/wholeDoc.ts`), which makes a save ignore `select`, so its versions are whole too.
- Deletion jobs (`src/jobs/`): which rows are due is written once, in `due.ts`; the job, its cap, the check under the lock and the number an Admin types all use it. Each row is locked first and checked again in a statement of its own. A new clean-up with a cap goes into `CLEAN_UPS` (`stopped.ts`), which also gives it the stopped-run screen.
- HTTP tests with cookies and 2-step: `Browser` in `test/http.ts`.
- One request, one database connection: inside a save or a transaction every call passes `req` or uses its `tx` (`requireTx` in `src/db/tables.ts`), or enough saves at once block the whole site. Libraries break this too, so a new plugin, a Payload upgrade or a new kind of save gets a case in `test/integration.connections.test.ts`, which leaves one connection free.
- A call to an outside service while a transaction is open (an upload hook, for example) needs a time limit that throws, as in `src/media/storage.ts`. All its tries together must end before the pool's `connectionTimeoutMillis` (`src/payload.config.ts`): change the two together.
- Server errors go to Sentry through `src/errorReport.ts` only: pages from `src/instrumentation.ts`, API requests and jobs from the logger (`src/logger.ts`). An error's own text never goes, unless it matches `SAFE` there. A line of our own is sent with its words when it is `logger.error({ msg, kind })`, so `msg` must be fixed words, never a name, an address or a file name. Tests use `test/fakeSentry.ts`.
- Payload adds routes of its own to every login collection (`node_modules/payload/dist/auth/endpoints/index.js`), with no hourly limit, and `test/security.openapi.test.ts` does not report them. For a new login collection or a Payload upgrade, go through that list: keep, close, or replace each with an endpoint of ours on the same path, as `staffForgotPassword` does.
- A guard that judges a request reads each value as Payload finally uses it. Some Payload endpoints read `depth` from the whole address, past the query parser's 1,000 parameters, and then cut it with `parseInt`: `9e-7` becomes 9.
- `payload-totp` stays the last plugin. Public collections opt out with `custom.totp.disableAccessWrapper` and wrap the staff branch with `totpAccess` (doc 07 G13).
- Fake data only, locally and on preview. No secrets in the repo.
- Required checks are strict: a PR behind `main` will not auto-merge. Run `gh pr update-branch <n>` (with the `idublinfourir-dotcom` token) and let CI rerun.
- Commits and PRs carry no AI co-author or attribution lines. No em or en dashes anywhere.
- Public pages (`src/app/(frontend)`, all but `account/`) read only through `src/site/data.ts`: anonymous, `overrideAccess: false`, cached under the site's version number (`src/site/versioned.ts`). The database raises that number at commit, once per transaction, for any change to a row the public pages show: a trigger on each such table and its child tables (`src/db/siteVersion.ts`, in the `public_pages` migration), so a script or psql counts too. A new public table needs the same trigger (a test fails without it); TRUNCATE is not covered. Page text lives in `src/site/text.ts`. The buttons to the student pages have their addresses in `src/site/portal.ts`.
- `/go/<slug>` and `/api/search` are Payload endpoints (`src/site/go.ts`, `src/site/search.ts`), so they are in `openapi.json`; `next.config.mjs` rewrites `/go/*` to the first. Search reads Postgres full-text columns on four tables and then re-reads every hit through the access rules.
