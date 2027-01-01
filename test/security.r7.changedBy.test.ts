import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { NO_NAME } from '../src/facts/words'
import { staffBrowser } from './applications.helpers'
import { FACTS, makeRow, op, publish, uid } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { accountBrowser, call, cost, halfway, type Who, watch } from './route.helpers'
import { savedBy } from '../src/facts/changedBy' // last: it loads payload-totp, which the line below replaces a part of

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// C3 (D-110): every fact and each of its versions say who saved them. The server decides that, and only an Admin or an Editor reads it.
type Staff = Awaited<ReturnType<typeof staffBrowser>>
let payload: Payload
let admin: Staff
let editor: Staff
const outside = {} as Record<string, Who>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  ;[admin, editor] = [await staffBrowser(payload, 'admin'), await staffBrowser(payload, 'editor')]
  await payload.db.pool.query(`UPDATE users SET name = 'Erin Editor' WHERE id = $1`, [editor.id])
  await payload.db.pool.query(`UPDATE users SET name = 'Ada Admin' WHERE id = $1`, [admin.id])
  Object.assign(outside, { 'a visitor': null, 'a student': await accountBrowser(payload), 'a company person': await accountBrowser(payload, 'company'), 'an Editor without the code': await halfway(payload, 'editor') })
  for (const role of ['adviser', 'sales', 'builder', 'teacher', 'fineanswer'] as const) outside[role] = await staffBrowser(payload, role)
})
afterAll(() => payload.destroy())

const erin = () => `Erin Editor (${editor.email})`
const ada = () => `Ada Admin (${admin.email})`
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const table = (slug: string) => slug.replaceAll('-', '_')
// What is stored: the row, then its versions from the oldest to the newest.
const stored = async (slug: string, id: string) => [
  (await q(`SELECT changed_by AS who FROM ${table(slug)} WHERE id = $1`, [id]))[0].who,
  ...(await q(`SELECT version_changed_by AS who FROM _${table(slug)}_v WHERE parent_id = $1 ORDER BY version_updated_at`, [id])).map((v) => v.who),
]
const json = { 'content-type': 'application/json' }

it('the facts have it. What else keeps a history does not', () => {
  const entities = [...payload.config.collections, ...payload.config.globals].filter((c) => c.versions)
  const has = (c: (typeof entities)[number]) => c.flattenedFields.some((f) => f.name === 'changedBy')
  expect(entities.filter(has).map((c) => c.slug).sort()).toEqual([...FACTS].sort())
  expect(entities.filter((c) => !has(c)).map((c) => c.slug).sort()).toEqual(['pages', 'retention-settings', 'short-links', 'site-settings'])
})

describe.each(FACTS)('%s', (slug) => {
  it('each save names who did it, whatever the request says; our own code names nobody', async () => {
    const data = { ...(await makeRow(payload, slug)), changedBy: 'FORGED' }
    const { body } = await editor.send('POST', `/${slug}`, { ...data, _status: 'published' })
    const id = body.doc.id as string
    expect(body.doc.changedBy).toBe(erin())
    const one = async (who: Staff, query: string, more: object = {}) => expect((await who.send('PATCH', `/${slug}/${id}${query}`, { reviewEveryMonths: 7, changedBy: 'FORGED', ...more })).status).toBe(200)
    await one(admin, '')
    await one(editor, '?draft=true', { changedBy: null })
    expect((await call(admin, 'PATCH', `/${slug}?where[id][equals]=${id}`, JSON.stringify({ reviewEveryMonths: 8, changedBy: 'FORGED' }), json)).status).toBe(200) // "Edit many"
    await op(payload, 'update', slug, { reviewEveryMonths: 9 }, { id })
    expect(await stored(slug, id)).toEqual([null, erin(), ada(), erin(), ada(), null])
    // "Restore this version", live and as a draft: whoever does it, never whom the old version names.
    const versions = await payload.findVersions({ collection: slug, where: { parent: { equals: id } }, sort: 'updatedAt' })
    expect((await editor.send('POST', `/${slug}/versions/${versions.docs[1].id}`)).status).toBe(200)
    expect((await admin.send('POST', `/${slug}/versions/${versions.docs[0].id}?draft=true`)).status).toBe(200)
    // "Unpublish" changes the status alone. The version it adds says who.
    expect((await editor.send('PATCH', `/${slug}/${id}`, { _status: 'draft' })).status).toBe(200)
    expect((await stored(slug, id)).slice(-3)).toEqual([erin(), ada(), erin()])
  })

  it('nobody outside reads it: no endpoint, no `depth`, `select`, `populate`, `where` or `sort`', async () => {
    const row = await publish(payload, slug)
    await editor.send('PATCH', `/${slug}/${row.id}`, { reviewEveryMonths: 7 })
    expect((await stored(slug, row.id))[0]).toBe(erin())
    const SEEN = /Erin Editor|changedBy/
    expect((await call(editor, 'GET', `/${slug}/${row.id}`)).text, 'the control: an Editor sees it').toMatch(SEEN)
    for (const [name, who] of Object.entries(outside)) {
      const read = [`/${slug}/${row.id}`, `/${slug}?where[id][equals]=${row.id}`, `/${slug}/${row.id}?depth=2&draft=true`, `/${slug}/${row.id}?select[changedBy]=true`, `/${slug}?select[changedBy]=true&limit=5`, `/${slug}?depth=2&populate[${slug}][changedBy]=true&populate[partners][changedBy]=true&limit=5`, `/${slug}/versions?limit=5`, `/${slug}/versions?where[version.changedBy][like]=Erin`]
      for (const path of read) expect((await call(who, 'GET', path)).text, `${name} ${path}`).not.toMatch(SEEN)
      const asked = [`/${slug}?where[changedBy][like]=Erin`, `/${slug}?where[changedBy][exists]=true`, `/${slug}?where[or][0][changedBy][equals]=x`, `/${slug}/count?where[changedBy][like]=Erin`, `/${slug}?sort=changedBy`, `/${slug}?sort=-changedBy`]
      for (const path of asked) {
        const { json: answer, status } = await call(who, 'GET', path)
        expect([name, path, [400, 403].includes(status), answer.docs, answer.totalDocs]).toEqual([name, path, true, undefined, undefined])
      }
      for (const [method, body] of [['POST', { changedBy: 'x' }], ['PATCH', { changedBy: 'x' }]] as const) {
        const answer = await call(who, method, method === 'POST' ? `/${slug}` : `/${slug}/${row.id}`, JSON.stringify(body), json)
        expect([name, method, answer.status]).toEqual([name, method, 403])
        expect(answer.text).not.toMatch(/Erin Editor/)
      }
    }
    expect((await stored(slug, row.id))[0]).toBe(erin())
  })
})

it('nor through a fact that links to it, GraphQL or the search', async () => {
  const intake = await publish(payload, 'offerings')
  const word = `W${uid().slice(0, 8)}`
  await editor.send('PATCH', `/courses/${intake.course}`, { title: word, _status: 'published' })
  for (const [name, who] of Object.entries(outside)) {
    for (const path of [`/offerings/${intake.id}?depth=2`, `/offerings/${intake.id}?depth=2&populate[courses][changedBy]=true`, `/search?q=${word}`]) expect((await call(who, 'GET', path)).text, `${name} ${path}`).not.toMatch(/Erin Editor|changedBy/)
    for (const path of ['/offerings?where[course.changedBy][like]=Erin', '/offerings?sort=course.changedBy']) expect([400, 403], `${name} ${path}`).toContain((await call(who, 'GET', path)).status)
    const browser = who ?? new Browser()
    for (const query of [`{ Course(id: "${intake.course}") { title changedBy } }`, `{ Offering(id: "${intake.id}") { course { changedBy } } }`, '{ Courses(where: { changedBy: { like: "Erin" } }) { totalDocs } }', '{ versionsCourses { docs { version { changedBy } } } }']) {
      expect(JSON.stringify((await browser.graphql(query)).data ?? null), `${name} ${query}`).not.toMatch(/Erin Editor|totalDocs":[1-9]/)
    }
  }
})

it('it stays as it was when the person is renamed, switched off or deleted', async () => {
  const gone = await staffBrowser(payload, 'editor')
  const { id } = await publish(payload, 'essentials')
  await gone.send('PATCH', `/essentials/${id}`, { reviewEveryMonths: 7 })
  const name = `Test Staff (${gone.email})`
  const before = await stored('essentials', id)
  expect(before[0]).toMatch(new RegExp(`^.+ \\(${gone.email}\\)$`))
  await admin.send('PATCH', `/users/${gone.id}`, { name: 'Somebody Else', deactivatedAt: '2026-12-30T12:00:00.000Z' })
  expect(await stored('essentials', id), name).toEqual(before)
  // The screens never delete staff (D-144), and the database may: no fact is tied to the staff row.
  expect((await admin.send('DELETE', `/users/${gone.id}`)).status).toBe(403)
  await q('DELETE FROM users WHERE id = $1', [gone.id])
  expect(await stored('essentials', id)).toEqual(before)
  expect((await admin.send('GET', `/essentials/${id}`)).body.changedBy).toBe(before[0])
})

it('a page of staff that is open is not told that a colleague was here because of it, and is when one was', async () => {
  const { id } = await publish(payload, 'courses')
  const open = async () => (await editor.send('GET', `/courses/${id}?draft=true&depth=0`)).body
  let page = await open()
  for (const query of ['?draft=true', '', '?draft=true']) {
    const saved = await editor.send('PATCH', `/courses/${id}${query}`, { ...page, subject: `s${query}`, openedVersion: page.updatedAt })
    expect(saved.status).toBe(200)
    page = saved.body.doc
  }
  await admin.send('PATCH', `/courses/${id}?draft=true`, { subject: 'mine' })
  expect((await editor.send('PATCH', `/courses/${id}?draft=true`, { ...page, openedVersion: page.updatedAt })).status).toBe(409)
})

it('the page of one version says who saved it, or that no name is known, for one statement that reads at most 6 pages', async () => {
  const { id } = await publish(payload, 'courses')
  await editor.send('PATCH', `/courses/${id}`, { subject: 'x' })
  const [first, second] = await q('SELECT id FROM _courses_v WHERE parent_id = $1 ORDER BY version_updated_at', [id])
  const as = async (user: { id: string } | null, totp = true) => createLocalReq({ user: user ? ({ ...(await payload.findByID({ collection: 'users', id: user.id })), collection: 'users', _strategy: totp ? 'totp' : 'local-jwt' } as never) : undefined }, payload)
  const req = await as(admin)
  const { result, queries } = await watch(payload, () => savedBy(req, 'courses', second.id))
  expect(result).toBe(`Saved by ${erin()}`)
  expect(queries).toHaveLength(1)
  expect((await cost(payload, queries)).pages).toBeLessThanOrEqual(6)
  expect(await savedBy(await as(editor), 'courses', first.id)).toBe(NO_NAME)
  for (const bad of [uid(), 'x', '']) expect(await savedBy(req, 'courses', bad)).toBeNull()
  for (const no of [await as(null), await as(editor, false), await as(outside.adviser as Staff)]) expect(await savedBy(no, 'courses', second.id)).toBeNull()
})
