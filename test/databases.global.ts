import { execFileSync } from 'node:child_process'
import pg from 'pg'
import { dbTarget } from '../src/load/guard'

// Test files run side by side, so each worker has a database of its own, made new for every run: copies of one that
// `payload migrate` has filled. It starts with what Supabase grants its Data API roles in `postgres`, so that
// security.rls.test.ts still proves that the migrations take it all away. (`postgres` itself cannot be copied: the
// workers of pg_net and pg_cron stay connected to it.)
export const WORKERS = 4 // the cores of a GitHub runner

export const databaseOf = (worker: number | string) => {
  const url = new URL(process.env.DATABASE_URL!)
  url.pathname = `/iec_test_${worker}`
  return url.href
}

const run = async (url: string, ...statements: string[]) => {
  const client = new pg.Client({ connectionString: url })
  await client.connect()
  try {
    for (const statement of statements) await client.query(statement)
  } finally {
    await client.end()
  }
}

export default async () => {
  if (!process.env.DATABASE_URL) process.loadEnvFile('.env.example')
  const url = process.env.DATABASE_URL!
  dbTarget(url, false) // databases are dropped below: only ever on this computer
  const all = Array.from({ length: WORKERS + 1 }, (_, n) => `iec_test_${n}`)
  await run(url, ...all.map((name) => `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`), 'CREATE DATABASE iec_test_0')
  await run(
    databaseOf(0),
    'GRANT USAGE ON SCHEMA public TO anon, authenticated',
    ...['TABLES', 'SEQUENCES', 'FUNCTIONS'].map((kind) => `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON ${kind} TO anon, authenticated`),
  )
  execFileSync('npx', ['payload', 'migrate'], { env: { ...process.env, DATABASE_URL: databaseOf(0) }, stdio: ['ignore', 'ignore', 'inherit'] })
  await run(url, ...all.slice(1).map((name) => `CREATE DATABASE ${name} TEMPLATE iec_test_0`))
}
