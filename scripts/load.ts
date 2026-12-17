// First data load (doc 06 section 7). Run by hand:
//   npx payload run scripts/load.ts -- <folder with the four CSV files> [--write] [--publish] [--allow-remote]
// Without --write nothing is written (a dry run). --publish only counts together with --write.
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { getPayload } from 'payload'
import config from '@payload-config'
import { dbTarget } from '../src/load/guard'
import { failed, loadSheet, report } from '../src/load/run'
import { FILES, readSheet } from '../src/load/sheet'

// `payload run` ends the process with exit code 0 itself, so every path here ends with process.exit(code).
const USAGE = 'Usage: npx payload run scripts/load.ts -- <folder> [--write] [--publish] [--allow-remote]'
const quit = (code: number, message: string): never => {
  console.error(message)
  process.exit(code)
}

let args: ReturnType<typeof parseArgs<{ allowPositionals: true; options: { write: { type: 'boolean' }; publish: { type: 'boolean' }; 'allow-remote': { type: 'boolean' }; 'dry-run': { type: 'boolean' } } }>>
try {
  args = parseArgs({
    args: process.argv.slice(2),
    allowPositionals: true,
    strict: true,
    options: { write: { type: 'boolean' }, publish: { type: 'boolean' }, 'allow-remote': { type: 'boolean' }, 'dry-run': { type: 'boolean' } },
  })
} catch (e) {
  quit(2, `${(e as Error).message}\n${USAGE}`)
}
const { values, positionals } = args!
if (positionals.length !== 1) quit(2, `Give exactly one folder.\n${USAGE}`)
if (values.write && values['dry-run']) quit(2, `--write and --dry-run contradict each other.\n${USAGE}`)
const dir = positionals[0]
const write = !!values.write
const publish = !!values.publish

try {
  console.log(`Database: ${dbTarget(process.env.DATABASE_URL, !!values['allow-remote'])}`)
  if (!existsSync(dir) || !statSync(dir).isDirectory()) quit(1, `Folder not found: ${dir}`)
  const bytes = Object.fromEntries(FILES.filter((f) => existsSync(path.join(dir, f))).map((f) => [f, readFileSync(path.join(dir, f))]))
  const sheet = readSheet(bytes, { publish })
  const opts = { publish, dryRun: !write }
  if (publish && !write) console.log('--publish has no effect without --write: this is a dry run (it shows what publishing would do).')
  const payload = await getPayload({ config })
  const results = await loadSheet(payload, sheet, opts)
  console.log(report(sheet, results, opts))
  await payload.destroy()
  process.exit(failed(sheet, results) ? 1 : 0)
} catch (e) {
  quit(1, (e as Error).message)
}
