import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getCourse, getPage, getPartner, listCourses } from '../src/site/data'
import { GET as sitemap } from '../src/app/(frontend)/sitemap.xml/route'
import { cached, forgetSeenVersion } from '../src/site/versioned'
import { op, publish, rich } from './facts.helpers'
import { payloadInstance } from './helpers'
import { CoursePage, document, make, word } from './public.helpers'

// A cache that behaves like Next's unstable_cache for what matters here: the key is the key parts plus the arguments,
// a stored answer is returned as it is, and a call that throws stores nothing.
const store = vi.hoisted(() => new Map<string, unknown>())
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>, keys: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keys, args])
      if (store.has(key)) return store.get(key)
      const value = await fn(...args)
      store.set(key, value)
      return value
    },
  revalidateTag: vi.fn(),
}))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())

describe('a read that began before a change', () => {
  it('is not found after it: the cache key holds the site version, raised in the change\'s transaction', async () => {
    const partner = await publish(payload, 'partners', { slug: `r-${word()}`, name: 'Old name' })
    let release = () => {}
    const gate = new Promise<void>((resolve) => (release = resolve))
    const read = cached('race', async (id: string) => {
      const doc = await payload.findByID({ collection: 'partners', id, overrideAccess: false, depth: 0 })
      await gate // the read has the old row and is slow to finish
      return doc.name
    })
    const inflight = read(partner.id)
    await new Promise((r) => setTimeout(r, 50))
    await op(payload, 'update', 'partners', { name: 'New name', _status: 'published' }, { id: partner.id }) // the change is committed
    release()
    expect(await inflight).toBe('Old name') // it began before the change
    expect(await read(partner.id), 'a request after the change must not get the answer saved by the slow read').toBe('New name')
  })
})

// Whether a deadline has passed changes with the clock and not with the data, so it must not be part of what is kept.
it('"Apply" leaves the course page when the last deadline passes, with the same kept course; "Save" stays', async () => {
  const k = word()
  const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid' })
  const campus = await make(payload, 'campuses', { partner: partner.id, name: 'Main', city: 'Testville' })
  const course = await make(payload, 'courses', { partner: partner.id, title: `Course ${k}`, slug: `c-${k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
  const links = async () => [...(await document(CoursePage, { params: { partner: `u-${k}`, course: `c-${k}` } })).matchAll(/href="(\/account\/(?:saved|applications)[^"]*)"/g)].map((m) => m[1])
  const [save, apply] = [`/account/saved?course=${course.id}`, `/account/applications/new?course=${course.id}`]
  expect(await links(), 'no intake at all').toEqual([save])
  await make(payload, 'offerings', { course: course.id, campus: campus.id, intakeMonth: 9, intakeYear: 2090, feeNonEuCents: 100, applicationDeadline: '2090-03-01T12:00:00.000Z' })
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime('2090-03-01T20:00:00.000Z')
    expect(await links()).toEqual([save, apply])
    const size = store.size
    vi.setSystemTime('2090-03-02T09:00:00.000Z')
    expect(await links()).toEqual([save])
    expect(store.size, 'the same kept answers').toBe(size)
  } finally {
    vi.useRealTimers()
  }
})

describe('answers that found nothing are not kept', () => {
  it('cached(): a null answer runs again, a real one is kept', async () => {
    let calls = 0
    const none = cached('none', async () => (calls++, null))
    await none()
    await none()
    expect(calls).toBe(2)
    let real = 0
    const some = cached('some', async () => (real++, { ok: true }))
    expect(await some()).toEqual({ ok: true })
    await some()
    expect(real).toBe(1)
  })

  it('invented partner, course, page and filter addresses make no cache entry; real ones make one each', async () => {
    const k = word()
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid' })
    const course = await make(payload, 'courses', { partner: partner.id, title: `Course ${k}`, slug: `c-${k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
    const page = await publish(payload, 'pages', { title: 'P', slug: `p-${k}`, body: rich() })
    const LIST = { level: undefined, partner: undefined, campus: undefined, page: 1 }
    const before = store.size
    for (let i = 0; i < 20; i++) {
      expect(await getPartner(`nope-${i}`)).toBeNull()
      expect(await getCourse(`u-${k}`, `nope-${i}`)).toBeNull()
      expect(await getCourse(`nope-${i}`, `c-${k}`)).toBeNull()
      expect(await getPage(`nope-${i}`)).toBeNull()
      expect((await listCourses({ ...LIST, partner: `u-${k}`, page: 50 + i })).courses.length).toBeGreaterThan(0) // past the end: the last page
      expect((await listCourses({ ...LIST, partner: `nope-${i}` })).courses).toEqual([])
      expect((await listCourses({ ...LIST, partner: `u-${k}`, campus: crypto.randomUUID() })).courses).toEqual([])
    }
    const partners = store.size // getPartners() and the last page of the list may have been kept, nothing per invented address
    expect(partners - before).toBeLessThanOrEqual(3)
    expect(await getPartner(`u-${k}`)).not.toBeNull()
    expect(await getCourse(`u-${k}`, `c-${k}`)).not.toBeNull()
    expect(await getPage(`p-${k}`)).not.toBeNull()
    expect(course.id).toBeTruthy()
    expect(page.id).toBeTruthy()
  })

  it('a page number past the end shows the last page', async () => {
    const k = word()
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid' })
    await make(payload, 'courses', { partner: partner.id, title: `Course ${k}`, slug: `c-${k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
    const last = await listCourses({ level: undefined, partner: `u-${k}`, campus: undefined, page: 77 })
    expect(last.courses).toHaveLength(1)
    expect(last.page).toBe(1)
  })
})

describe('a change made outside Payload', () => {
  it('a course archived by direct SQL leaves the cached page and the sitemap at once', async () => {
    const k = word()
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid' })
    const course = await make(payload, 'courses', { partner: partner.id, title: `Course ${k}`, slug: `c-${k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
    expect(await getCourse(`u-${k}`, `c-${k}`)).not.toBeNull() // now kept under the current version
    expect(await (await sitemap()).text()).toContain(`c-${k}`)
    await payload.db.pool.query(`UPDATE courses SET archived_at = now() WHERE id = $1`, [course.id])
    for (let round = 0; round < 3; round++) {
      expect(await getCourse(`u-${k}`, `c-${k}`), `round ${round}: still served from the cache`).toBeNull()
      expect(await (await sitemap()).text()).not.toContain(`c-${k}`)
    }
  })
})

describe('the version row is missing', () => {
  it('nothing is served from or stored in the cache, so an archived course cannot come back, before or after the next change', async () => {
    const k = word()
    const partner = await make(payload, 'partners', { name: `Uni ${k}`, slug: `u-${k}`, website: 'https://u.test.invalid' })
    const course = await make(payload, 'courses', { partner: partner.id, title: `Course ${k}`, slug: `c-${k}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
    expect(await getCourse(`u-${k}`, `c-${k}`)).not.toBeNull() // kept under the current number
    await payload.db.pool.query('DELETE FROM site_version')
    const kept = store.size
    expect(await getCourse(`u-${k}`, `c-${k}`), 'read straight from the database').not.toBeNull()
    expect(await getPage(`p-${k}`)).toBeNull()
    expect(store.size, 'nothing is stored while the row is missing').toBe(kept)
    // archived without the trigger running (the row stays missing): the page must go
    const c = await payload.db.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query('SET LOCAL session_replication_role = replica')
      await c.query('UPDATE courses SET archived_at = now() WHERE id = $1', [course.id])
      await c.query('COMMIT')
    } finally {
      c.release()
    }
    expect((await payload.db.pool.query('SELECT 1 FROM site_version')).rowCount).toBe(0)
    expect(await getCourse(`u-${k}`, `c-${k}`), 'before the next change').toBeNull()
    expect(await (await sitemap()).text()).not.toContain(`c-${k}`)
    await payload.db.pool.query(`INSERT INTO short_links (slug, target_url, kind) VALUES ($1, 'https://x.test.invalid', 'essentials')`, [`m-${k}`]) // the next change
    expect(await getCourse(`u-${k}`, `c-${k}`), 'after the next change').toBeNull()
    expect(await (await sitemap()).text()).not.toContain(`c-${k}`)
  })
})

describe('the version number cannot be read', () => {
  const down = () => vi.spyOn(payload.db.drizzle, 'execute').mockRejectedValue(new Error('connection refused'))

  it('pages already seen are served under the last number; a change made meanwhile shows after the database returns', async () => {
    const k = word()
    const partner = await publish(payload, 'partners', { slug: `o-${k}`, name: 'Before' })
    const read = cached('outage', async (id: string) => (await payload.findByID({ collection: 'partners', id, overrideAccess: false, depth: 0 })).name)
    expect(await read(partner.id)).toBe('Before') // seen: the number is known
    const spy = down()
    try {
      expect(await read(partner.id)).toBe('Before') // the database cannot give the number: the kept page is served
      await payload.db.pool.query(`UPDATE partners SET name = 'After' WHERE id = $1`, [partner.id]) // changed while the number is unreadable
      expect(await read(partner.id), 'stale during the outage is accepted').toBe('Before')
    } finally {
      spy.mockRestore()
    }
    expect(await read(partner.id), 'nothing was kept under a wrong number: the real one is used again').toBe('After')
  })

  it('with no number seen yet the error shows', async () => {
    forgetSeenVersion()
    const spy = down()
    try {
      await expect(cached('unseen', async () => 1)()).rejects.toThrow('connection refused')
    } finally {
      spy.mockRestore()
    }
    expect(await cached('unseen', async () => 1)()).toBe(1)
  })
})
