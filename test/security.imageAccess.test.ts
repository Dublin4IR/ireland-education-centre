import { rmSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { op, publish } from './facts.helpers'
import { asked, imageRequests, images } from './fakeImages'
import { payloadInstance } from './helpers'
import { added, CACHE, notCached, png, show, word } from './images.helpers'
import { accountBrowser, call, halfway, type Who } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// B4, B5 and B6 of fix round 1: an image is public only as the logo of a partner the public may see that gave permission.
const PRIVATE = 'private, no-store'
const ON = '2026-01-05T12:00:00.000Z'
const ARCHIVED = '2026-12-10T12:00:00.000Z'
type Image = { id: string; filename: string; url: string; alt: string; etag: string }
let payload: Payload
const OUTSIDE = ['a visitor', 'a student', 'a company person', 'adviser', 'sales', 'builder', 'teacher', 'fineanswer'] as const
const NO_CODE = ['admin without 2-step', 'editor without 2-step'] as const
const INSIDE = ['admin', 'editor'] as const
const who = {} as Record<(typeof OUTSIDE)[number] | (typeof NO_CODE)[number] | (typeof INSIDE)[number], Who>

// Every way a logo can be public, and every way it can not be.
const PUBLIC = ['published', 'published, with a newer draft', 'published again', 'shared, one of the two public', 'shared, both public'] as const
const HIDDEN = [
  'of a draft', 'unpublished again', 'archived', 'without a permission date', 'permission only in a newer draft', 'permission taken back',
  'only in a newer draft', 'replaced by another logo', 'shared, neither public', 'used by nobody',
] as const
type State = (typeof PUBLIC)[number] | (typeof HIDDEN)[number]
const image = {} as Record<State, Image>
const partner = {} as Partial<Record<State, string>>

beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  who['a visitor'] = null
  who['a student'] = await accountBrowser(payload)
  who['a company person'] = await accountBrowser(payload, 'company')
  for (const role of ['adviser', 'sales', 'builder', 'teacher', 'fineanswer', ...INSIDE] as const) who[role] = await staffBrowser(payload, role)
  who['admin without 2-step'] = await halfway(payload, 'admin')
  who['editor without 2-step'] = await halfway(payload, 'editor')
  for (const state of [...PUBLIC, ...HIDDEN]) {
    const alt = `alt-${word()}`
    const doc = await added(who.editor!, { data: await png() }, { alt })
    image[state] = { ...doc, alt, etag: (await call(who.admin, 'GET', `/media/file/${doc.filename}`)).headers.get('etag')! }
  }
  const id = (state: State) => image[state].id
  const change = (partnerId: string, data: object, draft = false) => op(payload, 'update', 'partners', { ...data }, { id: partnerId, draft })
  const live = async (state: State, extra: object = {}) => (partner[state] = (await show(payload, id(state), extra)).id)

  await live('published')
  await change(await live('published, with a newer draft'), { logo: id('only in a newer draft') }, true)
  const again = await live('published again')
  await change(again, { _status: 'draft' })
  await change(again, { _status: 'published' })
  await live('shared, one of the two public', { archivedAt: ARCHIVED })
  await live('shared, one of the two public') // the public one last: it is the one looked at through its partner

  await live('shared, both public') // and it is still one image in a list or a count
  await live('shared, both public')

  partner['of a draft'] = (await op(payload, 'create', 'partners', { name: 'D', slug: `d-${word()}`, logo: id('of a draft'), logoPermissionOn: ON }, { draft: true })).id
  await change(await live('unpublished again'), { _status: 'draft' })
  await live('archived', { archivedAt: ARCHIVED })
  await live('without a permission date', { logoPermissionOn: null })
  await change(await live('permission only in a newer draft', { logoPermissionOn: null }), { logoPermissionOn: ON }, true)
  await change(await live('permission taken back'), { logoPermissionOn: null, _status: 'published' })
  await change(await live('replaced by another logo'), { logo: id('published'), _status: 'published' })
  await live('shared, neither public', { archivedAt: ARCHIVED })
  await live('shared, neither public', { logoPermissionOn: null })
})
beforeEach(() => void (imageRequests.length = 0))
afterAll(async () => {
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

const open = (caller: Who, state: State, query = '', more: Record<string, string> = {}, method: 'GET' | 'HEAD' = 'GET') => call(caller, method, `/media/file/${image[state].filename}${query}`, undefined, more)
const WAYS: [string, Record<string, string>, 'GET' | 'HEAD'][] = [
  ['GET', {}, 'GET'],
  ['a range', { range: 'bytes=0-3' }, 'GET'],
  ['HEAD', {}, 'HEAD'],
]
const states = [...PUBLIC, ...HIDDEN]

describe.each(OUTSIDE)('B4 %s', (name) => {
  it('opens a public logo', async () => {
    for (const state of PUBLIC) {
      const res = await open(who[name], state)
      expect(res.status, state).toBe(200)
      expect(res.bytes.equals(images.get(image[state].filename)!.body), state).toBe(true)
    }
  })

  it('gets a 404 for every other image, however it is asked for, and storage is not asked', async () => {
    for (const state of HIDDEN) {
      for (const [way, headers, method] of [...WAYS, ['If-None-Match', { 'if-none-match': image[state].etag }, 'GET'], ['If-None-Match: *', { 'if-none-match': '*' }, 'GET']] as const) {
        const res = await open(who[name], state, '', headers, method)
        expect(res.status, `${state}: ${way}`).toBe(404)
        notCached(res, `${state}: ${way}`)
        expect(res.headers.get('etag'), `${state}: ${way}`).toBeNull()
      }
    }
    expect(asked()).toEqual([])
  })

  it('finds only the public ones in the list, the count, by id and by a filter', async () => {
    const ids = states.map((s, i) => `where[id][in][${i}]=${image[s].id}`).join('&')
    const wanted = PUBLIC.map((s) => image[s].id).sort()
    const all = await call(who[name], 'GET', `/media?limit=100&${ids}`)
    expect(all.json.docs.map((d: Image) => d.id).sort()).toEqual(wanted)
    expect(all.json.totalDocs).toBe(PUBLIC.length)
    expect((await call(who[name], 'GET', `/media/count?${ids}`)).json.totalDocs).toBe(PUBLIC.length)
    const newest = await call(who[name], 'GET', '/media?limit=100&draft=true&sort=-createdAt')
    for (const state of states) {
      const { id, filename, alt } = image[state]
      const isPublic = (PUBLIC as readonly string[]).includes(state)
      expect(newest.text.includes(filename), `${state}: the whole list`).toBe(isPublic)
      expect((await call(who[name], 'GET', `/media/${id}`)).status, `${state}: by id`).toBe(isPublic ? 200 : 404)
      for (const filter of [`where[filename][equals]=${filename}`, `where[url][like]=${filename}`, `where[alt][equals]=${alt}`, `where[or][0][id][equals]=${id}&where[or][1][id][equals]=${id}`]) {
        expect((await call(who[name], 'GET', `/media?${filter}`)).json.totalDocs, `${state}: ${filter}`).toBe(isPublic ? 1 : 0)
        expect((await call(who[name], 'GET', `/media/count?${filter}`)).json.totalDocs, `${state}: count, ${filter}`).toBe(isPublic ? 1 : 0)
      }
    }
  })

  it('sees nothing of a hidden logo through its partner, by reading or by filtering', async () => {
    for (const state of states) {
      if (!partner[state]) continue
      const isPublic = (PUBLIC as readonly string[]).includes(state)
      for (const path of [`/partners/${partner[state]}?depth=1`, `/partners/${partner[state]}?depth=2&draft=true`, `/partners?depth=1&where[id][equals]=${partner[state]}`]) {
        const { text } = await call(who[name], 'GET', path)
        for (const s of states.filter((x) => (HIDDEN as readonly string[]).includes(x))) for (const key of ['filename', 'alt'] as const) expect(text.includes(image[s][key]), `${path} shows ${key} of "${s}"`).toBe(false)
        if (isPublic && !path.includes('draft')) expect(text, path).toContain(image[state].filename)
      }
      // Letter by letter, a filter through the link would tell the name.
      if (!isPublic) {
        const { status, json } = await call(who[name], 'GET', `/partners?where[logo.filename][like]=${image[state].filename}`)
        expect(status === 200 ? json.totalDocs : 0, `${state}: a filter through the partner`).toBe(0)
      }
    }
  })
})

it.each(NO_CODE)('B4 %s opens and lists no hidden image', async (name) => {
  for (const state of HIDDEN) {
    for (const [way, headers, method] of WAYS) expect([403, 404], `${state}: ${way}`).toContain((await open(who[name], state, '', headers, method)).status)
    for (const path of [`/media/${image[state].id}`, '/media?limit=100&sort=-createdAt', `/partners/${partner[state] ?? image[state].id}?depth=1`]) expect((await call(who[name], 'GET', path)).text, `${state}: ${path}`).not.toContain(image[state].filename)
  }
  expect(asked()).toEqual([])
})

it.each(INSIDE)('B4 %s lists and opens every image', async (name) => {
  const ids = states.map((s, i) => `where[id][in][${i}]=${image[s].id}`).join('&')
  expect((await call(who[name], 'GET', `/media?limit=100&${ids}`)).json.totalDocs).toBe(states.length)
  for (const state of states) {
    expect((await call(who[name], 'GET', `/media/${image[state].id}`)).json.filename, state).toBe(image[state].filename)
    const res = await open(who[name], state)
    expect([res.status, res.bytes.equals(images.get(image[state].filename)!.body)], state).toEqual([200, true])
  }
  // And the logo in a draft, as the edit screen reads it.
  expect((await call(who[name], 'GET', `/partners/${partner['published, with a newer draft']}?depth=1&draft=true`)).json.logo.filename).toBe(image['only in a newer draft'].filename)
})

describe('B5 the cache header', () => {
  // A shared cache keeps by the address alone, so what one person gets the next may get too.
  const kinds: [string, (state: State) => Record<string, string>, number][] = [
    ['the whole image', () => ({}), 200],
    ['a range', () => ({ range: 'bytes=0-3' }), 206],
    ['not changed', (state) => ({ 'if-none-match': image[state].etag }), 304],
  ]
  it.each(kinds)('a public logo is kept by the shared cache: %s', async (_, headers, status) => {
    for (const name of [...OUTSIDE, ...INSIDE]) {
      const res = await open(who[name], 'published', '', headers('published'))
      expect([name, res.status, res.headers.get('cache-control')]).toEqual([name, status, CACHE])
    }
  })

  it.each(kinds)('any other image, which only Admin and Editor get, is not: %s', async (_, headers, status) => {
    for (const name of INSIDE)
      for (const state of HIDDEN) {
        const res = await open(who[name], state, '', headers(state))
        expect([name, state, res.status, res.headers.get('cache-control')]).toEqual([name, state, status, PRIVATE])
      }
  })

  it('a bad range, a missing object and a refusal are not kept, whoever asks', async () => {
    const lost = await added(who.editor!, { data: await png() })
    await show(payload, lost.id)
    images.delete(lost.filename)
    for (const name of ['a visitor', ...INSIDE] as const) {
      const bad = await open(who[name], 'published', '', { range: 'bytes=999999-' })
      expect(bad.status).toBe(416)
      notCached(bad, `${name}: 416`)
      const gone = await call(who[name], 'GET', `/media/file/${lost.filename}`)
      expect(gone.status).toBe(404)
      notCached(gone, `${name}: 404`)
    }
  })

  it('follows the partner: the same Admin, the same logo, before and after it leaves the site', async () => {
    const doc = await added(who.editor!, { data: await png() })
    const { id } = await show(payload, doc.id)
    const get = async (name: 'admin' | 'a visitor') => {
      const res = await call(who[name], 'GET', `/media/file/${doc.filename}`)
      return [res.status, res.headers.get('cache-control')]
    }
    expect([await get('admin'), await get('a visitor')]).toEqual([[200, CACHE], [200, CACHE]])
    await payload.db.pool.query('UPDATE partners SET archived_at = now() WHERE id = $1', [id])
    expect([await get('admin'), (await get('a visitor'))[0]]).toEqual([[200, PRIVATE], 404])
    await payload.db.pool.query('UPDATE partners SET archived_at = NULL WHERE id = $1', [id])
    expect([await get('admin'), await get('a visitor')]).toEqual([[200, CACHE], [200, CACHE]])
  })
})

describe('B6 an address with something after a `?`', () => {
  // The last one is what /admin adds to its thumbnails (@payloadcms/ui, appendCacheTag).
  const QUERIES = ['?x=1', '?', '?prefix=', '?x', '?=', '?&', '?depth=0', '?where[id][exists]=true', `?${encodeURIComponent('2026-12-24T10:00:00.000Z')}`]
  it.each([...OUTSIDE, ...NO_CODE])('is not there for %s, and storage is not asked', async (name) => {
    for (const state of ['published', 'of a draft'] as const)
      for (const query of QUERIES)
        for (const [way, headers, method] of WAYS) {
          const res = await open(who[name], state, query, headers, method)
          // Before the 2-step code a staff member is refused every image, with a 403.
          expect((NO_CODE as readonly string[]).includes(name) ? [403, 404] : [404], `${state} ${query} ${way}`).toContain(res.status)
          notCached(res, `${state} ${query} ${way}`)
        }
    expect(asked()).toEqual([])
  })

  it.each(INSIDE)('opens for %s, as the thumbnails of /admin need', async (name) => {
    for (const state of ['published', 'of a draft'] as const)
      for (const query of [QUERIES[0], QUERIES[1], QUERIES.at(-1)!]) {
        const res = await open(who[name], state, query)
        expect([res.status, res.bytes.equals(images.get(image[state].filename)!.body)], `${state} ${query}`).toEqual([200, true])
      }
    expect((await open(who[name], 'of a draft', QUERIES.at(-1))).headers.get('cache-control')).toBe(PRIVATE)
  })
})

describe('another spelling of the address is no second copy', () => {
  const hex = (c: string) => `%${c.charCodeAt(0).toString(16)}`
  const SPELLINGS = (name: string) => [hex(name[0]) + name.slice(1), name.replaceAll('.', '%2E'), name.replaceAll('.', '%2e'), [...name].map(hex).join('')]
  it.each([...OUTSIDE, ...NO_CODE])('not there for %s, and storage is not asked', async (name) => {
    for (const other of SPELLINGS(image.published.filename)) {
      const res = await call(who[name], 'GET', `/media/file/${other}`)
      expect((NO_CODE as readonly string[]).includes(name) ? [403, 404] : [404], other).toContain(res.status)
      notCached(res, other)
    }
    expect(asked()).toEqual([])
  })
  it.each(INSIDE)('opens for %s and is never kept', async (name) => {
    for (const other of SPELLINGS(image.published.filename)) {
      const res = await call(who[name], 'GET', `/media/file/${other}`)
      expect([res.status, res.headers.get('cache-control')], other).toEqual([200, PRIVATE])
    }
  })
  it('a name with spaces, accents and signs opens by the address Payload gives, and by no other', async () => {
    const doc = await added(who.editor!, { data: await png() })
    await show(payload, doc.id)
    // No upload makes such a name today (`storedName`), but a script or an old row can have one.
    const name = `Ärzte & (co) 'x' + é 50% ${word()}.png`
    images.set(name, images.get(doc.filename)!)
    await payload.db.pool.query('UPDATE media SET filename = $1, url = $2 WHERE id = $3', [name, `/api/media/file/${encodeURIComponent(name)}`, doc.id])
    const { url } = (await call(null, 'GET', `/media/${doc.id}`)).json
    const right = await call(null, 'GET', url.replace('/api', ''))
    expect([right.status, right.headers.get('cache-control')]).toEqual([200, CACHE])
    for (const other of [url.replace('%C3%84', '%c3%84'), url.replace('%26', '&'), url.replace('(', '%28'), url.replace("'", '%27')]) {
      expect(other).not.toBe(url)
      expect((await call(null, 'GET', other.replace('/api', ''))).status, other).toBe(404)
    }
  })
})

it('B4 a partner made and published later makes its logo public at once', async () => {
  const doc = await added(who.editor!, { data: await png() })
  const status = async () => (await call(null, 'GET', `/media/file/${doc.filename}`)).status
  expect(await status()).toBe(404)
  await publish(payload, 'partners', { logo: doc.id })
  expect(await status()).toBe(200)
})
