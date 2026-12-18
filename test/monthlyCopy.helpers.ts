import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

// The monthly copy script (scripts/monthly-copy.sh) run with a FAKE `supabase` on the PATH. The real one is never
// started and nothing here touches the network or Supabase. `mode` tells the fake what to do:
//   ok (default): writes a believable dump to the -f file     empty: the data dump has no rows
//   zero: writes an empty file                                fail: prints the address it was given, exits 1
export const SCRIPT = path.resolve('scripts/monthly-copy.sh')
export const PASSWORD = 'p%40ss%2Fw0rd+x&y' // as it sits in an address: percent-encoded
export const PLAIN = 'p@ss/w0rd+x&y' // what the CLI may print back
export const URL = `postgres://postgres.abcdefgh:${PASSWORD}@aws-0-test.pooler.invalid:5432/postgres?sslmode=require`
export const KEY = 'a long enough test key 123'

const FAKE = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$FAKE_LOG"
out=''; prev=''; kind=schema
for a in "$@"; do
  [ "$prev" = -f ] && out=$a
  [ "$a" = --role-only ] && kind=roles
  [ "$a" = --data-only ] && kind=data
  prev=$a
done
case "$FAKE_MODE" in
  fail) echo "error: failed to connect to $FAKE_URL (password $FAKE_PLAIN)" >&2; exit 1 ;;
  zero) : > "$out"; exit 0 ;;
esac
case "$kind" in
  roles) printf 'CREATE ROLE "fake_role";\\n' > "$out" ;;
  schema) printf 'CREATE TABLE public.people (id int, name text);\\nCREATE TABLE public.empty (id int);\\n' > "$out" ;;
  data)
    printf 'COPY "public"."people" ("id", "name") FROM stdin;\\n' > "$out"
    [ "$FAKE_MODE" = empty ] || printf '1\\tAda Test\\n2\\tBob Test\\n3\\tCe\\\\tTest\\n' >> "$out"
    printf '\\\\.\\n\\nCOPY "public"."empty" ("id") FROM stdin;\\n\\\\.\\n' >> "$out" ;;
esac
`

export type Run = { status: number | null; out: string; log: string[]; dir: string; home: string; tmp: string }
export const setup = () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'iec-copy-'))
  const bin = path.join(dir, 'bin')
  mkdirSync(bin)
  writeFileSync(path.join(bin, 'supabase'), FAKE)
  chmodSync(path.join(bin, 'supabase'), 0o755)
  const home = path.join(dir, 'gnupg')
  mkdirSync(home, { mode: 0o700 })
  const tmp = path.join(dir, 'tmp')
  mkdirSync(tmp)
  writeFileSync(path.join(dir, 'key'), `${KEY}\n`)
  return { dir, bin, home, tmp, key: path.join(dir, 'key') }
}

// Runs the script. The fake is first on the PATH; the rest is the system's, so gpg, awk and the rest are the real ones.
export const run = (s: ReturnType<typeof setup>, args: string[], mode = 'ok', env: Record<string, string> = {}, input?: string, cwd?: string, bashFlags: string[] = []): Run => {
  const log = path.join(s.dir, 'log')
  writeFileSync(log, '')
  const res = spawnSync('bash', [...bashFlags, SCRIPT, ...args], {
    encoding: 'utf8',
    cwd: cwd ?? s.dir,
    input: input ?? '',
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { PATH: `${s.bin}:/usr/bin:/bin`, HOME: s.dir, GNUPGHOME: s.home, TMPDIR: s.tmp, FAKE_LOG: log, FAKE_MODE: mode, FAKE_URL: URL, FAKE_PLAIN: PLAIN, NODE_ENV: 'test', ...env },
  })
  return { status: res.status, out: `${res.stdout}\n${res.stderr}`, log: readFileSync(log, 'utf8').split('\n').filter(Boolean), dir: s.dir, home: s.home, tmp: s.tmp }
}

// The real gpg, on its own empty key folder, decrypting with `key` (the right one unless a test says otherwise).
export const decrypt = (s: ReturnType<typeof setup>, file: string, key = KEY) =>
  spawnSync('gpg', ['--batch', '--quiet', '--pinentry-mode', 'loopback', '--passphrase', key, '--decrypt', file], { encoding: 'utf8', env: { PATH: '/usr/bin:/bin', GNUPGHOME: s.home, NODE_ENV: 'test' } })
