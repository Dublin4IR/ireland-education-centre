# Runbook

How to run and fix the IEC platform. Started in M0; each milestone adds its part.

## Local setup

See `CLAUDE.md`, Commands.

## CI

`.github/workflows/checks.yml` runs two jobs on every pull request. Both are required on `main`:
- `lint`: `npm audit --audit-level=high`, ESLint, `tsc`, `next build`.
- `test`: migrations on a throwaway Supabase-image Postgres, a missing-migration check, then all tests.

Pull requests merge by squash, automatically once both are green (D-176).

## Not set up yet

- Supabase project `iec-preview`: waiting for the Supabase plan decision (Q-035).
- Vercel project `iec` and the deployed skeleton: waits for the database.
- Sentry project `iec`.
