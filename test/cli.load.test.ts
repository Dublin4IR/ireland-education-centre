import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { count, files, purge, simple, tag } from './load.helpers'
import { payloadInstance } from './helpers'

// The real command, because `payload run` ends the process itself and used to swallow the exit code.
let payload: Payload
const T = tag()
const dirs: string[] = []
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(async () => {
  dirs.forEach((d) => rmSync(d, { recursive: true, force: true }))
  await purge(payload, T)
  await payload.destroy()
})

const folder = (rows: Parameters<typeof files>[0], patch: (f: Record<string, string>) => void = () => {}) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'iec-load-'))
  dirs.push(dir)
  const f = files(rows)
  patch(f)
  for (const [name, text] of Object.entries(f)) writeFileSync(path.join(dir, name), text)
  return dir
}
const run = (args: string[], env: Record<string, string> = {}) =>
  new Promise<{ code: number; out: string }>((resolve) =>
    execFile('npx', ['payload', 'run', 'scripts/load.ts', '--', ...args], { env: { ...process.env, ...env }, timeout: 120_000 }, (err, stdout, stderr) =>
      resolve({ code: err ? ((err as { code?: number }).code ?? 99) : 0, out: stdout + stderr }),
    ),
  )

describe('load command', () => {
  it('writes nothing by default and says it is a dry run (exit 0)', async () => {
    const r = await run([folder(simple(`${T} Cli One`))])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/DRY RUN/)
    expect(await count(payload, 'partners', `${T}-cli-one`)).toBe(0)
  })
  it('--publish without --write is still a dry run and says so', async () => {
    const r = await run([folder(simple(`${T} Cli Two`)), '--publish'])
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/--publish has no effect without --write/)
    expect(await count(payload, 'partners', `${T}-cli-two`)).toBe(0)
  })
  it('the fake sheet in test/sheet passes a dry run with --publish', async () => {
    const r = await run(['test/sheet', '--publish'])
    expect(r.out).not.toMatch(/PROBLEM|SKIPPED/)
    expect(r.code).toBe(0)
    expect(r.out).toMatch(/WOULD LOAD Example College/)
  })
  it('--write loads, and exits 0', async () => {
    const r = await run([folder(simple(`${T} Cli Three`)), '--write'])
    expect(r.code).toBe(0)
    expect(await count(payload, 'partners', `${T}-cli-three`)).toBe(1)
  })
  it('exits 1 for a sheet with problems, writing nothing', async () => {
    const dir = folder(simple(`${T} Cli Four`), (f) => (f['courses.csv'] = 'a\n"x'))
    const r = await run([dir, '--write'])
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/PROBLEM courses\.csv/)
    expect(await count(payload, 'partners', `${T}-cli-four`)).toBe(0)
  })
  it('exits 1 for a missing folder or a folder with missing files', async () => {
    expect((await run(['/nonexistent/folder'])).code).toBe(1)
    expect((await run([mkdtempSync(path.join(tmpdir(), 'iec-empty-'))])).code).toBe(1)
  })
  it('refuses unknown flags and more than one folder (exit 2), writing nothing', async () => {
    const dir = folder(simple(`${T} Cli Five`))
    for (const args of [[dir, '--dry-runn'], [dir, '--wirte'], [dir, dir, '--write'], ['--write']]) {
      const r = await run(args)
      expect(r.code, args.join(' ')).toBe(2)
    }
    expect(await count(payload, 'partners', `${T}-cli-five`)).toBe(0)
  })
  it('refuses a remote database before connecting, without printing the password (exit 1)', async () => {
    const r = await run([folder(simple(`${T} Cli Six`)), '--write'], { DATABASE_URL: 'postgres://u:topsecret@db.remote.invalid:5432/prod' })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/not on this computer/)
    expect(r.out).not.toContain('topsecret')
  })
  it('judges the host pg uses, not the one in front of ?host=', async () => {
    const r = await run([folder(simple(`${T} Cli Seven`)), '--write'], { DATABASE_URL: 'postgres://u:topsecret@localhost/iec?host=db.remote.invalid' })
    expect(r.code).toBe(1)
    expect(r.out).toMatch(/db\.remote\.invalid/)
    expect(r.out).not.toContain('topsecret')
  })
})
