import config from '@payload-config'
import { handleEndpoints, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadSheet } from '../src/load/run'
import { readSheet } from '../src/load/sheet'
import { getCourse, listCourses } from '../src/site/data'
import { isSlug } from '../src/site/rules'
import { api, graphql } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { admin, type Doc, editor, op } from './facts.helpers'
import { payloadInstance } from './helpers'
import { files, purge, simple, tag } from './load.helpers'
import { make, word } from './public.helpers'

// Every published course has a counted link (S3), and that link goes to the course's official address of now (S2).
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

let payload: Payload
const T = tag()
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await purge(payload, T)
  await payload.destroy()
})

const TAG = 'utm_source=irelandeducation.ie&utm_medium=referral&utm_campaign=courses'
type Link = { id: string; slug: string; target_url: string; kind: string; url_tag: string | null; course_id: string }
const q = async <T = Link>(text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows as T[]
const linksOf = (id: string) => q('SELECT * FROM short_links WHERE course_id = $1 ORDER BY created_at', [id])
const partner = (w = word()) => make(payload, 'partners', { name: `Uni ${w}`, slug: `u-${w}`, website: 'https://u.test.invalid' })
const data = (p: Doc, more: object = {}) => ({ partner: p.id, title: 'MSc Data', slug: 'msc-data', level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/one', ...more })
const course = (p: Doc, more: object = {}, draft = false) => make(payload, 'courses', data(p, more), draft)
const change = (id: string, more: object, opts: object = {}) => op(payload, 'update', 'courses', more as never, { id, ...opts })
const goes = async (slug: string) => (await handleEndpoints({ config, request: new Request(`http://localhost/api/go/${slug}?from=/courses`) })).headers.get('location')

describe('publishing a course', () => {
  it('makes one counted link, which the course page and the list use at once', async () => {
    const w = word()
    const c = await course(await partner(w))
    const links = await linksOf(c.id)
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ kind: 'partner_course', url_tag: TAG, target_url: 'https://u.test.invalid/one' })
    expect(links[0].slug).toMatch(/^msc-data-[0-9a-f]{8}$/)
    expect((await getCourse(`u-${w}`, 'msc-data'))!.go).toBe(links[0].slug)
    expect((await listCourses({ partner: `u-${w}`, page: 1 })).courses.map((x) => x.go)).toEqual([links[0].slug])
    expect(await goes(links[0].slug)).toBe(`https://u.test.invalid/one?${TAG}`)
  })

  it('a draft makes none, and gets one when it is published; saving, renaming and unpublishing change nothing more', async () => {
    const c = await course(await partner(), {}, true)
    await change(c.id, { title: 'Still a draft' }, { draft: true })
    expect(await linksOf(c.id)).toEqual([])
    await change(c.id, { _status: 'published' })
    const first = await linksOf(c.id)
    expect(first).toHaveLength(1)
    await change(c.id, { title: 'New name', slug: 'new-name', _status: 'published' })
    await change(c.id, { title: 'Draft over the live one' }, { draft: true })
    await change(c.id, { _status: 'draft' })
    await change(c.id, { _status: 'published' })
    expect(await linksOf(c.id)).toEqual(first)
  })

  it('two colleges with the same course name each get their own, also at the same moment', async () => {
    const [a, b] = [await partner(), await partner()]
    const [c, d] = await Promise.all([course(a), course(b)])
    const [[one], [two]] = [await linksOf(c.id), await linksOf(d.id)]
    expect(one.slug).not.toBe(two.slug)
  })

  it('a very long course slug still gives a link that /go/ answers to', async () => {
    const c = await course(await partner(), { slug: `${'a'.repeat(78)}-${'b'.repeat(200)}` })
    const [link] = await linksOf(c.id)
    expect(isSlug(link.slug), link.slug).toBe(true)
    expect(await goes(link.slug)).toContain('u.test.invalid/one')
  })

  it('two saves that arrive together make one link', async () => {
    const c = await course(await partner(), {}, true)
    // Both saves wait for a lock on the course row, then run into each other.
    await whileHeld(payload, ['SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', c.id], () => Promise.all([1, 2, 3, 4].map((n) => change(c.id, { duration: `${n} years`, _status: 'published' }))))
    expect(await linksOf(c.id)).toHaveLength(1)
  })

  it('a link staff made by hand is used and left alone; one of another kind does not count', async () => {
    const w = word()
    const c = await course(await partner(w), {}, true)
    const mine = await op(payload, 'create', 'short-links', { slug: `mine-${w}`, targetUrl: 'https://old.test.invalid/x', kind: 'partner_course', course: c.id, urlTag: 'utm_source=mine' })
    const before = await linksOf(c.id)
    await change(c.id, { _status: 'published' })
    expect(await linksOf(c.id)).toEqual(before)
    expect((await getCourse(`u-${w}`, 'msc-data'))!.go).toBe(mine.slug)
    const w2 = word()
    const d = await course(await partner(w2), {}, true)
    await op(payload, 'create', 'short-links', { slug: `other-${w2}`, targetUrl: 'https://old.test.invalid/x', kind: 'other', course: d.id })
    await change(d.id, { _status: 'published' })
    expect((await linksOf(d.id)).map((l) => l.kind)).toEqual(['other', 'partner_course'])
  })

  it('is one transaction: undone with the publish, and no link means no publish', async () => {
    const c = await course(await partner(), {}, true)
    const transactionID = (await payload.db.beginTransaction())!
    await op(payload, 'update', 'courses', { _status: 'published' }, { id: c.id, req: { transactionID } } as never)
    await payload.db.rollbackTransaction(transactionID)
    expect(await linksOf(c.id)).toEqual([])

    await q(`CREATE FUNCTION no_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.course_id = '${c.id}' THEN RAISE 'no'; END IF; RETURN NEW; END $$`)
    await q('CREATE TRIGGER no_link BEFORE INSERT ON short_links FOR EACH ROW EXECUTE FUNCTION no_link()')
    try {
      await expect(change(c.id, { _status: 'published' })).rejects.toThrow()
    } finally {
      await q('DROP FUNCTION no_link CASCADE')
    }
    expect((await q<{ _status: string }>('SELECT _status FROM courses WHERE id = $1', [c.id]))[0]._status).toBe('draft')
  })

  it('raises the version number of the site cache, also when the link alone is new', async () => {
    const version = async () => Number((await q<{ n: string }>('SELECT n FROM site_version WHERE id = 1'))[0].n)
    const c = await course(await partner())
    await q('DELETE FROM short_links WHERE course_id = $1', [c.id])
    const before = await version()
    await change(c.id, { _status: 'published' })
    expect(await linksOf(c.id)).toHaveLength(1) // a course published before this rule gets its link at the next publish
    expect(await version()).toBeGreaterThan(before)
  })

  it('works for an Editor, and gives nobody else a way to make links', async () => {
    const p = await partner()
    const c = await op(payload, 'create', 'courses', { ...data(p), sourceUrl: 'https://s.test.invalid', checkedOn: '2026-12-01T12:00:00.000Z', _status: 'published' }, { user: editor(), overrideAccess: false })
    expect(await linksOf(c.id)).toHaveLength(1)
    const d = await course(p, { slug: 'second' }, true)
    for (const user of [null, { ...admin(), role: 'sales' }, { ...admin(), role: 'adviser' }, { ...admin(), _strategy: 'local-jwt' }, { id: c.id, collection: 'accounts', kind: 'student' }])
      await expect(change(d.id, { _status: 'published' }, { user, overrideAccess: false })).rejects.toThrow(/not allowed|not found/i)
    expect((await api('PATCH', `/courses/${d.id}`, { _status: 'published' })).status).toBe(403)
    expect(JSON.stringify(await graphql(`mutation { updateCourse(id: "${d.id}", data: { _status: published }) { id } }`))).toContain('errors')
    expect(await linksOf(d.id)).toEqual([])
  })
})

// The answer may be trimmed as the caller asks; the link is made from the stored course all the same.
describe('publishing with a trimmed answer', () => {
  const FACT = { sourceUrl: 'https://s.test.invalid', checkedOn: '2026-12-01T12:00:00.000Z' }
  const NEW = { slug: 'new-slug', officialUrl: 'https://u.test.invalid/new', _status: 'published' }
  // Which of these the answer still has, for each address.
  const NAMES = ['title', 'slug', 'officialUrl', '_status']
  const TRIMMED: [string, string[]][] = [
    ['select[title]=true', ['title']],
    ['select[_status]=true', ['_status']],
    ['select[slug]=false', ['title', 'officialUrl', '_status']],
    ['select[officialUrl]=false', ['title', 'slug', '_status']],
    ['select[_status]=false', ['title', 'slug', 'officialUrl']],
    ['select[id]=false', NAMES],
  ]
  const has = (doc: object) => NAMES.filter((name) => name in doc)
  const oneNewLink = async (id: string) => {
    expect(await q('SELECT _status, slug, official_url FROM courses WHERE id = $1', [id])).toEqual([{ _status: 'published', slug: NEW.slug, official_url: NEW.officialUrl }])
    const links = await linksOf(id)
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({ kind: 'partner_course', target_url: NEW.officialUrl })
    expect(links[0].slug).toMatch(/^new-slug-[0-9a-f]{8}$/)
    expect(await goes(links[0].slug)).toBe(`${NEW.officialUrl}?${TAG}`)
  }

  it.each(TRIMMED)('PATCH and POST with %s', async (query, left) => {
    const ed = await staffBrowser(payload, 'editor')
    const { id } = await course(await partner(), {}, true)
    const draft = await ed.send('PATCH', `/courses/${id}?draft=true&${query}`, { title: 'Still a draft' })
    expect(draft.status, JSON.stringify(draft.body)).toBe(200)
    expect(await linksOf(id)).toEqual([])
    const changed = await ed.send('PATCH', `/courses/${id}?${query}`, NEW)
    expect(changed.status, JSON.stringify(changed.body)).toBe(200)
    expect(has(changed.body.doc)).toEqual(expect.arrayContaining(left))
    expect(has(changed.body.doc)).toHaveLength(left.length)
    await oneNewLink(id)

    const p = await partner()
    const made = await ed.send('POST', `/courses?${query}`, { ...data(p), ...FACT, ...NEW })
    expect(made.status, JSON.stringify(made.body)).toBe(201)
    expect(has(made.body.doc)).toHaveLength(left.length)
    await oneNewLink((await q<{ id: string }>('SELECT id FROM courses WHERE partner_id = $1', [p.id]))[0].id)
  })

  it.each(TRIMMED)('many at once with %s', async (query) => {
    const ed = await staffBrowser(payload, 'editor')
    const ids = (await Promise.all([1, 2, 3].map(async () => course(await partner(), {}, true)))).map((c) => c.id)
    const { status, body } = await ed.send('PATCH', `/courses?where[id][in]=${ids.join()}&${query}`, NEW)
    expect(status, JSON.stringify(body)).toBe(200)
    expect(body.docs).toHaveLength(3)
    for (const id of ids) await oneNewLink(id)
  })

  it('GraphQL that asks for the title only', async () => {
    const ed = await staffBrowser(payload, 'editor')
    const { id } = await course(await partner(), {}, true)
    const set = `slug: "${NEW.slug}", officialUrl: "${NEW.officialUrl}", _status: published`
    expect(await ed.graphql(`mutation { updateCourse(id: "${id}", data: { ${set} }) { title } }`)).toEqual({ data: { updateCourse: { title: 'MSc Data' } } })
    await oneNewLink(id)
    const p = await partner()
    const fact = `sourceUrl: "${FACT.sourceUrl}", checkedOn: "${FACT.checkedOn}", reviewEveryMonths: 6`
    expect(await ed.graphql(`mutation { createCourse(data: { partner: "${p.id}", title: "Made", level: master, visaStatus: adviser_checks, ${fact}, ${set} }) { title } }`)).toEqual({ data: { createCourse: { title: 'Made' } } })
    await oneNewLink((await q<{ id: string }>('SELECT id FROM courses WHERE partner_id = $1', [p.id]))[0].id)
  })

  it.each([undefined, { title: true }] as const)('an old version put back: live makes the link, as a draft makes none (select %o)', async (select) => {
    const { id } = await course(await partner(), NEW)
    await change(id, { slug: 'later', officialUrl: 'https://u.test.invalid/later', _status: 'draft' })
    await q('DELETE FROM short_links WHERE course_id = $1', [id])
    const { docs } = await payload.findVersions({ collection: 'courses', where: { and: [{ parent: { equals: id } }, { 'version._status': { equals: 'published' } }] } })
    const ed = await staffBrowser(payload, 'editor')
    expect((await ed.send('POST', `/courses/versions/${docs[0].id}?draft=true${select ? '&select[title]=true' : ''}`)).status).toBe(200)
    expect(await linksOf(id)).toEqual([])
    await payload.restoreVersion({ collection: 'courses', id: docs[0].id, select }) // only server code can trim this one
    await oneNewLink(id)
  })

  it('a draft saved over a live course without a link still makes none; the next publish does', async () => {
    const ed = await staffBrowser(payload, 'editor')
    const { id } = await course(await partner(), NEW)
    await q('DELETE FROM short_links WHERE course_id = $1', [id])
    for (const query of ['', '&select[title]=true']) expect((await ed.send('PATCH', `/courses/${id}?draft=true${query}`, { slug: 'only-a-draft', _status: 'draft' })).status).toBe(200)
    expect(await linksOf(id)).toEqual([])
    expect((await ed.send('PATCH', `/courses/${id}?select[title]=true`, NEW)).status).toBe(200)
    await oneNewLink(id)
  })
})

describe('the data loader', () => {
  const load = (name: string, opts: object) => loadSheet(payload, readSheet(files(simple(name, 3))), opts)
  const links = (name: string) => q('SELECT l.* FROM short_links l JOIN courses c ON c.id = l.course_id JOIN partners p ON p.id = c.partner_id WHERE p.name = $1', [name])
  it('makes no link for drafts or in a dry run, one for each course it publishes, and none twice', async () => {
    const name = `${T} College`
    const run = async (opts: object) => {
      const [result] = await load(name, opts)
      expect(result.error).toBeUndefined()
      return (await links(name)).length
    }
    expect(await run({})).toBe(0)
    expect(await run({ publish: true, dryRun: true })).toBe(0)
    expect(await run({ publish: true })).toBe(3)
    expect(await run({ publish: true })).toBe(3)
    expect(new Set((await links(name)).map((l) => l.course_id)).size).toBe(3)
  })
})

describe('/go/ of a course link', () => {
  it("follows the course's address of now, not the link's own copy, and not a draft", async () => {
    const c = await course(await partner())
    const [link] = await linksOf(c.id)
    await change(c.id, { officialUrl: 'https://u.test.invalid/two?id=7', _status: 'published' })
    expect(await goes(link.slug)).toBe(`https://u.test.invalid/two?id=7&${TAG}`)
    await change(c.id, { officialUrl: 'https://u.test.invalid/three' }, { draft: true })
    expect(await goes(link.slug)).toBe(`https://u.test.invalid/two?id=7&${TAG}`)
    await q("UPDATE short_links SET target_url = 'https://evil.test.invalid', url_tag = NULL WHERE id = $1", [link.id])
    expect(await goes(link.slug)).toBe('https://u.test.invalid/two?id=7')
  })

  it('goes home when the course is unpublished or archived, or its stored address is not https', async () => {
    const c = await course(await partner())
    const [{ slug, id }] = await linksOf(c.id)
    await change(c.id, { _status: 'draft' })
    expect(await goes(slug)).toBe('/')
    await change(c.id, { _status: 'published', archivedAt: '2026-12-05T12:00:00.000Z' })
    expect(await goes(slug)).toBe('/')
    await change(c.id, { _status: 'published', archivedAt: null })
    expect(await goes(slug)).toContain('u.test.invalid')
    const counted = await q('SELECT count FROM click_daily WHERE short_link_id = $1', [id])
    for (const bad of ['http://u.test.invalid/x', 'javascript:alert(1)', '//evil.test.invalid', 'data:text/html,x', '', null]) {
      await q('UPDATE courses SET official_url = $1 WHERE id = $2', [bad, c.id])
      expect(await goes(slug), String(bad)).toBe('/')
    }
    expect(await q('SELECT count FROM click_daily WHERE short_link_id = $1', [id])).toEqual(counted)
  })

  it('a link of another kind, or without a course, still goes to its own address', async () => {
    const w = word()
    const c = await course(await partner())
    await op(payload, 'create', 'short-links', { slug: `o-${w}`, targetUrl: 'https://own.test.invalid/a', kind: 'other', course: c.id })
    await op(payload, 'create', 'short-links', { slug: `n-${w}`, targetUrl: 'https://own.test.invalid/b', kind: 'partner_course' })
    expect(await goes(`o-${w}`)).toBe('https://own.test.invalid/a')
    expect(await goes(`n-${w}`)).toBe('https://own.test.invalid/b')
  })
})

it('the help texts of a counted link say that a course link does not use the target address', () => {
  const fields = payload.collections['short-links'].config.fields as { name?: string; admin?: { description?: string } }[]
  expect(fields.find((f) => f.name === 'targetUrl')?.admin?.description).toMatch(/course.*not used/i)
})
