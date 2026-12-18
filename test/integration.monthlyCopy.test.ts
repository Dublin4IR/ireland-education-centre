import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { KEY, PASSWORD, PLAIN, URL, decrypt, run, setup } from './monthlyCopy.helpers'

// scripts/monthly-copy.sh from start to end with a FAKE Supabase CLI and the real gpg, awk and sha256sum. The fake writes
// what `supabase db dump` writes (doc 07 9.2: roles, schema, data with COPY). No real database and no network: the
// script never opens a connection itself, only the CLI does.
const date = new Date().toLocaleDateString('sv') // yyyy-mm-dd, as `date +%F`

describe('a good run', () => {
  const s = setup()
  const out = path.join(s.dir, 'copy')
  const r = run(s, ['--db-url', URL, '--out', out, '--passphrase-file', s.key])

  it('makes the three Supabase CLI dumps of doc 07 9.2, each once, against the address it was given, to a file', () => {
    expect(r.status, r.out).toBe(0)
    expect(r.log).toHaveLength(3)
    const base = `db dump --db-url ${URL} -f F`
    expect(r.log.map((l) => l.replace(/-f \S+/, '-f F')).sort()).toEqual([base, `${base} --data-only --use-copy`, `${base} --role-only`].sort())
  })

  it('leaves three encrypted files and nothing else, readable by their owner only', () => {
    expect(readdirSync(out).sort()).toEqual([`iec-${date}-data.sql.gpg`, `iec-${date}-roles.sql.gpg`, `iec-${date}-schema.sql.gpg`])
    for (const f of readdirSync(out)) {
      expect(statSync(path.join(out, f)).mode & 0o077, f).toBe(0)
      expect(readFileSync(path.join(out, f)).includes('Ada Test'), 'no plain text in the file').toBe(false)
    }
    expect(readdirSync(s.tmp), 'the plain dumps and the key are removed').toEqual([])
  })

  it('each file decrypts with the key to what the CLI wrote, and not with another key', () => {
    expect(decrypt(s, path.join(out, `iec-${date}-roles.sql.gpg`)).stdout).toContain('CREATE ROLE "fake_role"')
    expect(decrypt(s, path.join(out, `iec-${date}-schema.sql.gpg`)).stdout).toContain('CREATE TABLE public.people')
    const data = decrypt(s, path.join(out, `iec-${date}-data.sql.gpg`)).stdout
    expect(data).toContain('COPY "public"."people"')
    expect(data).toContain('Ada Test')
    const wrong = decrypt(s, path.join(out, `iec-${date}-data.sql.gpg`), 'not the right key at all')
    expect(wrong.status).not.toBe(0)
    expect(wrong.stdout).not.toContain('Ada Test')
  })

  it('prints the checklist: sizes, rows in the data file, and where to upload', () => {
    for (const name of ['roles', 'schema', 'data']) expect(r.out).toMatch(new RegExp(`iec-${date}-${name}\\.sql\\.gpg\\s+\\d+ bytes`))
    expect(r.out).toContain('The data file holds 3 rows in 2 tables')
    expect(r.out).toContain('Upload the three .gpg files')
    expect(r.out).toContain('Keep the last 3 copies')
    expect(r.out).toContain('restore test')
  })

  it('never prints the password or the key, in either form, nor the whole address', () => {
    for (const secret of [PASSWORD, PLAIN, KEY, URL, 'sslmode']) expect(r.out, secret).not.toContain(secret)
    expect(r.out).toContain('aws-0-test.pooler.invalid:5432/postgres')
  })
})

describe('a bad run leaves no copy behind', () => {
  it('a failing CLI: exit 1, the CLI\'s words are shown but cleaned of the password, and no folder or file is left', () => {
    const s = setup()
    const out = path.join(s.dir, 'copy')
    const r = run(s, ['--db-url', URL, '--out', out, '--passphrase-file', s.key], 'fail')
    expect(r.status).toBe(1)
    expect(r.out).toContain('the Supabase CLI failed on roles')
    expect(r.out).toContain('failed to connect to <database address>')
    for (const secret of [PASSWORD, PLAIN, URL, KEY]) expect(r.out, secret).not.toContain(secret)
    expect(existsSync(out)).toBe(false)
    expect(readdirSync(s.tmp)).toEqual([])
    expect(r.log).toHaveLength(1)
  })

  it('a data file with no rows (the default dump holds none) is not a copy: exit 1, nothing left', () => {
    const s = setup()
    const out = path.join(s.dir, 'copy')
    const r = run(s, ['--db-url', URL, '--out', out, '--passphrase-file', s.key], 'empty')
    expect(r.status).toBe(1)
    expect(r.out).toContain('the data file has no rows')
    expect(existsSync(out)).toBe(false)
    expect(readdirSync(s.tmp)).toEqual([])
  })

  it('an empty file from the CLI is not a copy either', () => {
    const s = setup()
    const r = run(s, ['--db-url', URL, '--out', path.join(s.dir, 'copy'), '--passphrase-file', s.key], 'zero')
    expect(r.status).toBe(1)
    expect(r.out).toContain('file is empty')
    expect(existsSync(path.join(s.dir, 'copy'))).toBe(false)
  })

  it('an existing empty folder is used and stays, but empty, after a failure', () => {
    const s = setup()
    const out = path.join(s.dir, 'ready')
    mkdirSync(out)
    expect(run(s, ['--db-url', URL, '--out', out, '--passphrase-file', s.key], 'empty').status).toBe(1)
    expect(readdirSync(out)).toEqual([])
  })
})

it('with no TMPDIR the plain dumps go to memory-backed storage and are gone afterwards; the key is never in a file', () => {
  const s = setup()
  const here = () => (existsSync('/dev/shm') ? readdirSync('/dev/shm') : [])
  const before = here()
  const ok = run(s, ['--db-url', URL, '--out', path.join(s.dir, 'copy'), '--passphrase-file', s.key], 'ok', { TMPDIR: '', XDG_RUNTIME_DIR: '' })
  expect(ok.status, ok.out).toBe(0)
  expect(here().filter((f) => !before.includes(f))).toEqual([])
  expect(readFileSync(path.resolve('scripts/monthly-copy.sh'), 'utf8')).not.toMatch(/\$work\/key|passphrase-file "/)
})

it('the script is a plain bash file with the checks on: it does not read the environment for a database address', () => {
  const text = readFileSync(path.resolve('scripts/monthly-copy.sh'), 'utf8')
  expect(text).toMatch(/^#!\/usr\/bin\/env bash/)
  expect(text).toContain('set +x -euo pipefail')
  expect(text).not.toMatch(/DATABASE_URL|\bsource\s+\S*\.env|\.\s+\S*\.env/)
})
