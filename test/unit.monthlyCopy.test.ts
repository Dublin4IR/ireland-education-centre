import { chmodSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { KEY, PASSWORD, PLAIN, URL, run, setup } from './monthlyCopy.helpers'

// Argument checks of scripts/monthly-copy.sh (doc 07 9.2, M5). Each case must stop BEFORE the Supabase CLI is called:
// the fake logs every call, and the log must stay empty. Nothing here makes a copy.
const s = setup()
// Every spelling of a password the tests use, whole or in part: none may ever be printed.
const SECRETS = [PASSWORD, PLAIN, 'SECRETpw', 'pa/', 'Pa@ss', 'sup3rS3cret']
const refused = (args: string[], words: RegExp, env: Record<string, string> = {}) => {
  const r = run(s, args, 'ok', env)
  expect(r.status, `${args.join(' ')}\n${r.out}`).toBe(2)
  expect(r.out).toMatch(words)
  expect(r.log, 'the Supabase CLI must not have been called').toEqual([])
  for (const secret of SECRETS) expect(r.out, secret).not.toContain(secret)
}
const withKey = ['--passphrase-file', s.key]

describe('the database address', () => {
  it('is required, and an environment variable or .env file does not stand in for it', () => {
    refused([], /is required/)
    refused(withKey, /is required/)
    refused(withKey, /is required/, { DATABASE_URL: URL, SUPABASE_DB_URL: URL })
    writeFileSync(path.join(s.dir, '.env'), `DATABASE_URL=${URL}\n`)
    refused(withKey, /is required/)
  })

  it.each([
    ['not a database address', 'https://example.test.invalid/db'],
    ['no scheme', `user:${PASSWORD}@host.test.invalid:5432/postgres`],
    ['no host', `postgres://user:${PASSWORD}@/postgres`],
    ['only a port', `postgres://user:${PASSWORD}@:5432/postgres`],
    ['no database name', `postgres://user:${PASSWORD}@host.test.invalid:5432`],
    ['an empty database name', `postgres://user:${PASSWORD}@host.test.invalid:5432/?sslmode=require`],
    ['a / in the password and no @', 'postgres://user:pa/SECRETpw/postgres'],
    ['a / in the password and no @ or database', 'postgres://user:pa/SECRETpw'],
    ['a space in the host', 'postgres://user:Pa@ss@host .test.invalid:5432/postgres'],
    ['a port that is not a number', 'postgres://user:sup3rS3cret@host.test.invalid:54x32/postgres'],
    ['more after the database name', 'postgres://user:sup3rS3cret@host.test.invalid:5432/postgres/more'],
    ['a strange database name', 'postgres://user:sup3rS3cret@host.test.invalid:5432/post gres'],
    ['a second address', 'postgres://user:sup3rS3cret@host.test.invalid:5432/postgres postgres://x:y@z/w'],
  ])('%s is refused with nothing of it shown, and the password is not printed', (_name, url) => refused(['--db-url', url, ...withKey], /none of it is shown/))

  // A raw / ? or # in the password would make the Supabase CLI's own parser complain with a piece of it, so they are
  // refused (the password must be percent-encoded). A raw @ is understood: the host is what follows the LAST @.
  it.each([
    ['a raw / and @ in the password', 'postgres://user:pa/SECRETpw@host.test.invalid:5432/postgres'],
    ['a raw ? in the password', 'postgres://user:sup3rS3cret?x@host.test.invalid:5432/postgres'],
    ['a raw # in the password', 'postgres://user:sup3rS3cret#y@host.test.invalid:5432/postgres?sslmode=require'],
    ['a raw / ? and # in the password', 'postgres://user:sup3rS3cret/?#@host.test.invalid:5432/postgres'],
  ])('%s is refused with nothing of it shown, and the CLI is never called', (_name, url) => refused(['--db-url', url, ...withKey], /none of it is shown/))

  it('a raw @ in the password: shown as host:port/name only, and cleaned out of the CLI\'s words', () => {
    const url = 'postgres://user:Pa@ss@host.test.invalid:5432/postgres'
    const fail = run(s, ['--db-url', url, '--out', path.join(s.dir, `raw-${Math.random()}`), ...withKey], 'fail', { FAKE_URL: url, FAKE_PLAIN: 'Pa@ss' })
    expect(fail.status).toBe(1)
    expect(fail.out).toContain('<database address>')
    const ok = run(s, ['--db-url', url, '--out', path.join(s.dir, `raw-${Math.random()}`), ...withKey])
    expect(ok.status, ok.out).toBe(0)
    expect(ok.out).toContain('host.test.invalid:5432/postgres')
    for (const r of [fail, ok]) for (const secret of [...SECRETS, url]) expect(r.out, secret).not.toContain(secret)
  })

  it('a bash -x trace shows neither the address nor the key', () => {
    const r = run(s, ['--db-url', URL, '--out', path.join(s.dir, 'traced'), ...withKey], 'ok', {}, undefined, undefined, ['-x'])
    expect(r.status, r.out).toBe(0)
    for (const secret of [...SECRETS, KEY, 'sslmode']) expect(r.out, secret).not.toContain(secret)
  })

  it('--db-url-file: reads the address from a file only the owner can read, refuses one others can read, and never shows it', () => {
    const file = path.join(s.dir, 'address')
    writeFileSync(file, `${URL}\n`, { mode: 0o600 })
    const ok = run(s, ['--db-url-file', file, '--out', path.join(s.dir, 'from-file'), ...withKey])
    expect(ok.status, ok.out).toBe(0)
    expect(ok.out).not.toContain('warning')
    for (const secret of SECRETS) expect(ok.out, secret).not.toContain(secret)
    expect(ok.log[0]).toContain(`--db-url ${URL}`)
    for (const mode of [0o640, 0o604, 0o644, 0o660]) {
      chmodSync(file, mode)
      refused(['--db-url-file', file, ...withKey], /can be read by others/)
    }
    refused(['--db-url-file', path.join(s.dir, 'nope'), ...withKey], /no such file/)
    refused(['--db-url-file', file, '--db-url', URL, ...withKey], /not both/)
  })

  it('--db-url -: reads the address from a silent prompt, nothing on the command line', () => {
    const ok = run(s, ['--db-url', '-', '--out', path.join(s.dir, 'from-prompt'), ...withKey], 'ok', {}, `${URL}\n`)
    expect(ok.status, ok.out).toBe(0)
    expect(ok.out).not.toContain('warning')
    for (const secret of SECRETS) expect(ok.out, secret).not.toContain(secret)
    const bad = run(s, ['--db-url', '-', ...withKey], 'ok', {}, 'https://nothing.test.invalid/x\n')
    expect(bad.status).toBe(2)
    expect(bad.out).toContain('none of it is shown')
    expect(run(s, ['--db-url', '-', ...withKey], 'ok', {}, '').status, 'an empty answer').toBe(2)
  })

  it('--db-url URL still works, but warns that it is in the history and the process list', () => {
    const ok = run(s, ['--db-url', URL, '--out', path.join(s.dir, 'plain'), ...withKey])
    expect(ok.status).toBe(0)
    expect(ok.out).toMatch(/warning: --db-url URL keeps the password in your shell history and in the process list/)
  })

  it('needs a value after the flag, and refuses a flag it does not know', () => {
    refused(['--db-url'], /needs a value/)
    refused(['--db-url', ''], /needs a value/)
    refused(['--db-url', URL, '--passphrase-file'], /needs a value/)
    refused(['--db-url', URL, '--force'], /unknown argument: --force/)
    refused(['--db-url', URL, 'extra'], /unexpected argument/)
  })

  it('never echoes a wrong argument that is, or holds, the address with its password', () => {
    refused([`--db-url=${URL}`, ...withKey], /unknown argument: --db-url \(/)
    refused([URL, ...withKey], /unexpected argument \(the address goes after --db-url/)
    refused(['--db-url', URL, `--out=${URL}`], /unknown argument: --out \(/)
    refused(['--db-url', URL, `--password=${PASSWORD}`], /unknown argument: --password \(/)
  })
})

describe('the key', () => {
  it('is at least 16 characters', () => {
    writeFileSync(path.join(s.dir, 'short'), 'too short\n')
    refused(['--db-url', URL, '--passphrase-file', path.join(s.dir, 'short')], /at least 16 characters/)
  })
  it('comes from a file that exists, or is asked for at a terminal (there is none here)', () => {
    refused(['--db-url', URL, '--passphrase-file', path.join(s.dir, 'nope')], /no such file/)
    refused(['--db-url', URL], /no terminal to ask for the key/)
  })
  it('is never in the output', () => {
    const r = run(s, ['--db-url', URL, '--passphrase-file', s.key])
    expect(r.out).not.toContain(KEY)
  })
})

describe('the folder for the copy', () => {
  it('must be new or empty: nothing is ever written over an old copy', () => {
    const full = path.join(s.dir, 'full')
    mkdirSync(full)
    writeFileSync(path.join(full, 'old.sql.gpg'), 'x')
    refused(['--db-url', URL, '--out', full, ...withKey], /not an empty folder/)
    expect(readdirSync(full)).toEqual(['old.sql.gpg'])
    const file = path.join(s.dir, 'afile')
    writeFileSync(file, 'x')
    refused(['--db-url', URL, '--out', file, ...withKey], /not an empty folder/)
  })
})

it('with no --out the copy goes to a folder in the home folder, not the current one', () => {
  const home = path.join(s.dir, 'home')
  mkdirSync(home)
  const here = path.join(s.dir, 'here')
  mkdirSync(here)
  const r = run(s, ['--db-url', URL, ...withKey], 'ok', { HOME: home }, undefined, here)
  expect(r.status, r.out).toBe(0)
  expect(readdirSync(home).filter((f) => f.startsWith('iec-copy-'))).toHaveLength(1)
  expect(readdirSync(here)).toEqual([])
})

it('--help prints how to use it, calls nothing and exits 0', () => {
  const r = run(s, ['--help'])
  expect(r.status).toBe(0)
  expect(r.out).toContain('--db-url')
  expect(r.out).not.toContain('set -euo')
  expect(r.out).toContain('--db-url-file')
  expect(r.out).toContain('gpg and sha256sum') // the whole header, to its last line
  expect(r.log).toEqual([])
})
