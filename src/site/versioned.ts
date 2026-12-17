import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'
import { unstable_cache } from 'next/cache'
import { cache } from 'react'
import { getPayload } from 'payload'

// How the public site stays current (T1-08). Pages are made per request from cached reads. Every read is stored under
// the site's version number: one row, `site_version`, raised by the database itself once per transaction, at commit,
// for any change to a row the public pages show (src/db/siteVersion.ts). So a read that began before a change is
// stored under the old number and is never looked up again, whoever made the change (the admin, a script, psql), and
// an archived course cannot come back. The time below only tidies: it is not what keeps pages right.
// A TRUNCATE, or a load with session_replication_role = replica, raises nothing (see siteVersion.ts for the fix).
const TAG = 'site'
const REVALIDATE_SECONDS = 3600

// The last number this process read. If the database cannot answer, pages are served under it: stale pages during an
// outage are accepted (only an entry that already exists can be served, because making a new one needs the database,
// which fails and stores nothing). With no number seen yet there is nothing to fall back to and the error page shows.
// Once the database answers again the real number is used and nothing was ever stored under a wrong one: a read made
// under an old number holds data that is the same or newer, and the old number is not looked up again.
let lastSeen: string | null = null
export const forgetSeenVersion = () => void (lastSeen = null) // for tests

// Read once per request (React `cache`). null: the row is missing. Numbers are the time in milliseconds (see
// src/db/siteVersion.ts), so a new row never reuses an old one, but nothing can be said about entries kept before
// the row went: while it is missing the cache is not used at all.
const siteVersion = cache(async (): Promise<string | null> => {
  try {
    const result = (await (await getPayload({ config })).db.drizzle.execute(sql`SELECT n::text AS n FROM site_version WHERE id = 1`)) as unknown as { rows: { n: string }[] }
    const n = result.rows[0]?.n
    return n === undefined ? null : (lastSeen = n)
  } catch (err) {
    if (lastSeen === null) throw err
    return lastSeen
  }
})

// Answers that found nothing are not kept: an invented address would otherwise make an entry that is never read
// again. unstable_cache never stores a call that throws, so a miss is thrown inside it and caught outside.
class Miss<R> {
  constructor(readonly value: R) {}
}
export const cached = <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R>, isMiss: (r: R) => boolean = (r) => r === null) => {
  return async (...args: A): Promise<R> => {
    const version = await siteVersion()
    if (version === null) return fn(...args)
    const keep = unstable_cache(
      async (...a: A) => {
        const r = await fn(...a)
        if (isMiss(r)) throw new Miss(r)
        return r
      },
      [name, version],
      { tags: [TAG], revalidate: REVALIDATE_SECONDS },
    )
    try {
      return await keep(...args)
    } catch (err) {
      if (err instanceof Miss) return err.value as R
      throw err
    }
  }
}
