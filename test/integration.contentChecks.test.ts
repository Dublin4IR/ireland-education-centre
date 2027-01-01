import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { rmSync } from 'node:fs'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadSheet } from '../src/load/run'
import type { Sheet } from '../src/load/sheet'
import { staffBrowser } from './applications.helpers'
import { link, makeRow, op, publish, rich, uid } from './facts.helpers'
import { images } from './fakeImages'
import { payloadInstance } from './helpers'
import { added, ask, png } from './images.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Checks on what an Editor saves (28 Dec 2026): one college per intake, nothing twice, pictures in use, links by name.
let payload: Payload
let editor: Awaited<ReturnType<typeof staffBrowser>>
let admin: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  ;[editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
})
afterAll(async () => {
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

type Refusal = { errors: { message: string; data?: { errors: { path: string; message: string }[] } }[] }
const refusal = (body: Refusal) => ({ message: body.errors[0].message, boxes: body.errors[0].data?.errors.map((e) => e.path) })
const college = async (name = `College ${uid()}`) => {
  const partner = (await publish(payload, 'partners', { name })).id
  const course = (await publish(payload, 'courses', { partner, slug: `c-${uid()}` })).id
  const campus = (await publish(payload, 'campuses', { partner })).id
  return { name, partner, course, campus }
}
const intakeOf = async (c: { course: string; campus: string }, extra = {}) => ({ ...(await makeRow(payload, 'offerings')), course: c.course, campus: c.campus, ...extra })
const row = async (table: string, id: string) => (await payload.db.pool.query(`SELECT * FROM ${table} WHERE id = $1`, [id])).rows[0]

describe('K1 an intake has one college', () => {
  const WORDS = /another college/

  it('a campus of another college is refused on the campus box: published, as a draft, by an edit, many at once, GraphQL', async () => {
    const [a, b] = [await college(), await college()]
    const wrong = await intakeOf({ course: a.course, campus: b.campus })
    for (const [query, status] of [['', 'published'], ['?draft=true', 'draft']]) {
      const { status: code, body } = await editor.send('POST', `/offerings${query}`, { ...wrong, _status: status })
      expect(code, query).toBe(400)
      expect(refusal(body)).toEqual({ message: expect.stringMatching(WORDS), boxes: ['campus'] })
    }
    const good = (await op(payload, 'create', 'offerings', await intakeOf(a, { _status: 'published' }))).id
    for (const query of ['', '?draft=true']) {
      expect((await editor.send('PATCH', `/offerings/${good}${query}`, { campus: b.campus })).status).toBe(400)
      expect((await editor.send('PATCH', `/offerings/${good}${query}`, { course: b.course })).status).toBe(400)
      const many = await editor.send('PATCH', `/offerings?where[id][equals]=${good}${query.replace('?', '&')}`, { campus: b.campus })
      expect(many.body.errors[0].message, 'many').toMatch(WORDS)
      expect(many.body.docs).toEqual([])
    }
    const graph = await editor.graphql(`mutation { updateOffering(id: "${good}", data: { campus: "${b.campus}" }) { id } }`)
    expect(JSON.stringify(graph.errors)).toMatch(WORDS)
    expect((await row('offerings', good)).campus_id).toBe(a.campus)
    expect((await payload.findVersions({ collection: 'offerings', where: { parent: { equals: good } } })).totalDocs).toBe(1)
    // Both to the other college in one save is right.
    expect((await editor.send('PATCH', `/offerings/${good}`, { course: b.course, campus: b.campus })).status).toBe(200)
  })

  it('a draft is refused as soon as both are set, and may miss one of them', async () => {
    const [a, b] = [await college(), await college()]
    const { status, body } = await editor.send('POST', '/offerings?draft=true', { course: a.course })
    expect(status).toBe(201)
    expect((await editor.send('PATCH', `/offerings/${body.doc.id}?draft=true`, { campus: b.campus })).status).toBe(400)
    expect((await editor.send('PATCH', `/offerings/${body.doc.id}?draft=true`, { campus: a.campus })).status).toBe(200)
  })

  it('restoring an old version cannot bring a wrong pair back', async () => {
    const [a, b] = [await college(), await college()]
    const id = (await op(payload, 'create', 'offerings', await intakeOf(a, { _status: 'published' }))).id
    await payload.db.pool.query('UPDATE _offerings_v SET version_campus_id = $1 WHERE parent_id = $2', [b.campus, id])
    const { docs } = await payload.findVersions({ collection: 'offerings', where: { parent: { equals: id } } })
    expect((await editor.send('POST', `/offerings/versions/${docs[0].id}`)).status).toBe(400)
  })

  it('a move that waits in a draft counts too', async () => {
    const [a, b] = [await college(), await college()]
    await op(payload, 'update', 'courses', { partner: b.partner }, { id: a.course, draft: true })
    for (const campus of [a.campus, b.campus]) expect((await editor.send('POST', '/offerings?draft=true', { course: a.course, campus })).status).toBe(400)
  })

  it('a draft course that only ever had its college in a draft works', async () => {
    const [a, b] = [await college(), await college()]
    const course = (await op(payload, 'create', 'courses', { title: 'X', partner: a.partner }, { draft: true })).id
    await op(payload, 'update', 'courses', { partner: b.partner }, { id: course, draft: true })
    expect((await editor.send('POST', '/offerings?draft=true', { course, campus: b.campus })).status).toBe(201)
    expect((await editor.send('POST', '/offerings?draft=true', { course, campus: a.campus })).status).toBe(400)
  })

  it('a course or campus with intakes keeps its college; one without may move', async () => {
    const [a, b] = [await college(), await college()]
    const free = await college()
    await op(payload, 'create', 'offerings', await intakeOf(a), { draft: true })
    for (const [slug, id] of [['courses', a.course], ['campuses', a.campus]]) {
      for (const query of ['', '?draft=true']) {
        const { status, body } = await editor.send('PATCH', `/${slug}/${id}${query}`, { partner: b.partner })
        expect(status, slug + query).toBe(400)
        expect(refusal(body)).toEqual({ message: expect.stringMatching(/has intakes/), boxes: ['partner'] })
      }
      expect((await editor.send('PATCH', `/${slug}/${id}`, { partner: a.partner, sourceUrl: 'https://b.test.invalid' })).status).toBe(200)
    }
    expect((await editor.send('PATCH', `/courses/${free.course}`, { partner: b.partner, slug: `m-${uid()}` })).status).toBe(200)
    expect((await editor.send('PATCH', `/campuses/${free.campus}`, { partner: b.partner, name: 'Moved' })).status).toBe(200)
  })

  it('a draft course without a college cannot take one that its intakes do not have', async () => {
    const [a, b] = [await college(), await college()]
    const course = (await op(payload, 'create', 'courses', { title: 'X' }, { draft: true })).id
    await op(payload, 'create', 'offerings', { course, campus: a.campus }, { draft: true })
    expect((await editor.send('PATCH', `/courses/${course}?draft=true`, { partner: b.partner })).status).toBe(400)
    expect((await editor.send('PATCH', `/courses/${course}?draft=true`, { partner: a.partner })).status).toBe(200)
  })

  it('an intake and a move of its course at the same moment: the second waits, then is refused', async () => {
    const [a, b] = [await college(), await college()]
    const transactionID = (await payload.db.beginTransaction())!
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    await op(payload, 'create', 'offerings', await intakeOf(a), { draft: true, req } as never)
    const move = editor.send('PATCH', `/courses/${a.course}`, { partner: b.partner })
    await expect.poll(async () => (await payload.db.pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rows[0].n).toBe(1)
    await payload.db.commitTransaction(transactionID)
    expect((await move).status).toBe(400)
  })

  it('the loader is stopped by the same rule', async () => {
    const [a, b] = [await college(), await college()]
    // The wrong pair is made by hand, past every check, as an old mistake would be.
    const c = await row('courses', a.course)
    const fact = { sourceUrl: 'https://s.test.invalid', checkedOn: '2026-12-01T12:00:00.000Z' }
    await op(payload, 'create', 'offerings', await intakeOf(a, { _status: 'published' }))
    await payload.db.pool.query('UPDATE courses SET partner_id = $1 WHERE id = $2', [b.partner, a.course])
    const p = await row('partners', a.partner)
    const sheet = {
      stop: false, problems: [], blanks: [], skipped: [],
      partners: [{ name: p.name, row: 2, data: { slug: p.slug }, campuses: [{ name: 'Main', row: 2, data: { name: 'Main' } }], courses: [{ title: c.title, row: 2, data: { slug: c.slug } }], offerings: [{ course: c.title, campus: 'Main', year: 2029, month: 1, row: 7, data: { ...fact, intakeYear: 2029, intakeMonth: 1, feeNonEuCents: 1 } }] }],
    } as unknown as Sheet
    const [result] = await loadSheet(payload, sheet, { publish: true })
    expect(result.error).toMatch(WORDS)
    expect(result.error).toContain('row 7')
  })
})

describe('K1 names in the choice lists', () => {
  const pick = (slug: string, where: string) => editor.send('GET', `/${slug}?depth=0&draft=true&limit=10&select[label]=true&${where}`)

  it('a course and a campus carry the name of their college, also after it is renamed, and are found by their own name', async () => {
    const c = await college('Sample College Dublin')
    const title = `Data ${uid()}`
    await op(payload, 'update', 'courses', { title }, { id: c.course })
    expect((await pick('campuses', `where[id][equals]=${c.campus}`)).body.docs[0].label).toBe('Main, Sample College Dublin')
    const found = await pick('courses', `where[and][0][label][like]=${title.toLowerCase()}&sort=label`)
    expect(found.body.docs.map((d: { id: string; label: string }) => [d.id, d.label])).toEqual([[c.course, `${title}, Sample College Dublin`]])
    await op(payload, 'update', 'partners', { name: 'New Name' }, { id: c.partner })
    expect((await pick('campuses', `where[id][equals]=${c.campus}`)).body.docs[0].label).toBe('Main, New Name')
  })

  it('a draft without a college shows its own name', async () => {
    const id = (await op(payload, 'create', 'campuses', { name: 'Alone' }, { draft: true })).id
    expect((await pick('campuses', `where[id][equals]=${id}`)).body.docs[0].label).toBe('Alone')
  })
})

describe('K3 a picture in use stays', () => {
  it('live or in the newest draft of a partner: 409, one and many, and the file is still there; unused ones go', async () => {
    const [live, draft, old, free, more] = [await added(admin, { data: await png() }), await added(admin, { data: await png() }), await added(admin, { data: await png() }), await added(admin, { data: await png() }), await added(admin, { data: await png() })]
    await publish(payload, 'partners', { logo: live.id })
    const partner = (await publish(payload, 'partners', { logo: old.id })).id
    await op(payload, 'update', 'partners', { logo: draft.id }, { id: partner, draft: true })
    for (const used of [live, draft, old]) {
      const one = await ask(admin, 'DELETE', `/media/${used.id}`)
      expect(one.status).toBe(409)
      expect(one.json.errors[0].message).toMatch(/^Still used by partners/)
      expect((await ask(admin, 'DELETE', `/media?where[id][equals]=${used.id}`)).json.errors[0].message).toMatch(/Still used by partners/)
    }
    const mixed = await ask(admin, 'DELETE', `/media?where[id][in]=${live.id},${free.id}`)
    expect(mixed.json.docs.map((d: { id: string }) => d.id)).toEqual([free.id])
    // Of many, the words say which one stays, and where it is used (B24, C26).
    const college = (await payload.db.pool.query('SELECT name FROM partners WHERE logo_id = $1', [live.id])).rows[0].name
    expect(mixed.json.errors.map((e: { message: string }) => e.message)).toEqual([`Still used by partners (${college}), so ${live.filename} was not deleted. Take it out there first, also in drafts.`])
    expect((await ask(admin, 'DELETE', `/media/${more.id}`)).status).toBe(200)
    expect([live, draft, old, free, more].map((m) => images.has(m.filename))).toEqual([true, true, true, false, false])
    // Out of the partner everywhere: it may go.
    await op(payload, 'update', 'partners', { logo: null, _status: 'published' }, { id: partner })
    expect((await ask(admin, 'DELETE', `/media/${draft.id}`)).status).toBe(200)
  })
})

describe('K4 a refused link is named', () => {
  it.each([['guide-pages', 'body'], ['pages', 'body'], ['visa-steps', 'text']])('%s.%s: every bad link by its text and address', async (slug, field) => {
    const bad = ['http://one.test', 'javascript:alert(1)']
    const body = rich(...bad.map((url) => link({ linkType: 'custom', url })), link({ linkType: 'custom', url: 'https://good.test' }))
    const { status, body: answer } = await editor.send('POST', `/${slug}`, { ...(await makeRow(payload, slug)), [field]: body, _status: 'published' })
    expect(status).toBe(400)
    const [{ path, message }] = answer.errors[0].data.errors
    expect(path).toBe(field)
    for (const url of bad) expect(message).toContain(`"link" (${url})`)
    expect(message).not.toContain('good.test')
    expect(message).toMatch(/https:\/\//)
    expect((await editor.send('POST', `/${slug}?draft=true`, { ...(await makeRow(payload, slug)), [field]: body })).status, 'a draft may wait').toBe(201)
  })
})

describe('K6 the same thing twice', () => {
  it('an intake: the words and all four boxes, before the database, also in a draft', async () => {
    const c = await college()
    const same = await intakeOf(c, { _status: 'published' })
    const first = (await op(payload, 'create', 'offerings', same)).id
    const other = (await op(payload, 'create', 'offerings', { ...same, intakeMonth: 1 })).id
    const boxes = ['course', 'campus', 'intakeMonth', 'intakeYear']
    for (const query of ['', '?draft=true']) {
      for (const answer of [await editor.send('POST', `/offerings${query}`, same), await editor.send('PATCH', `/offerings/${other}${query}`, { intakeMonth: 9 })]) {
        expect(answer.status).toBe(400)
        expect(refusal(answer.body)).toEqual({ message: expect.stringMatching(/^This intake exists already/), boxes })
      }
    }
    expect((await editor.send('PATCH', `/offerings/${first}`, { feeNonEuCents: 5 })).status, 'its own save').toBe(200)
  })

  it('a campus name and a course slug of one partner', async () => {
    const c = await college()
    for (const [slug, field, id] of [['campuses', 'name', c.campus], ['courses', 'slug', c.course]]) {
      const { status, body } = await editor.send('POST', `/${slug}`, { ...(await makeRow(payload, slug)), partner: c.partner, [field]: (await row(slug, id))[field], _status: 'published' })
      expect(status).toBe(400)
      expect(refusal(body)).toEqual({ message: expect.stringMatching(/exists already/), boxes: [field] })
    }
  })

  it('two at the same moment: one is saved, the database refuses the other', async () => {
    const same = await intakeOf(await college(), { _status: 'published' })
    const answers = await Promise.all([1, 2, 3].map(() => editor.send('POST', '/offerings', same)))
    expect(answers.map((a) => a.status).sort()).toEqual([201, 400, 400])
  })
})

it('the checks read inside the transaction of the save', async () => {
  // A course, a campus and an intake that only this transaction can see.
  const transactionID = (await payload.db.beginTransaction())!
  try {
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    const make = async (slug: string, extra: object) => (await op(payload, 'create', slug, { ...(await makeRow(payload, slug)), ...extra, _status: 'published' }, { req } as never)).id
    const partner = await make('partners', {})
    const pair = { course: await make('courses', { partner }), campus: await make('campuses', { partner }) }
    const id = await make('offerings', pair)
    expect((payload.db as unknown as PostgresAdapter).sessions[transactionID]).toBeDefined()
    await expect(make('offerings', pair)).rejects.toThrow(/exists already/)
    expect(id).toBeTruthy()
  } finally {
    await payload.db.rollbackTransaction(transactionID)
  }
})
