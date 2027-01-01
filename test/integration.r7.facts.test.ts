import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadSheet } from '../src/load/run'
import type { Sheet } from '../src/load/sheet'
import { staffBrowser } from './applications.helpers'
import { type Doc, makeRow, op, publish, rich, uid } from './facts.helpers'
import { payloadInstance } from './helpers'
import { call, copies, cost, watch } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
// Node cannot load the style sheets of Payload's pages. Only the order that ours hands to them is looked at here.
vi.mock('@payloadcms/ui', () => ({ Gutter: 'div' }))
vi.mock('../node_modules/@payloadcms/next/dist/views/Version/index.js', () => ({ VersionView: 'div' }))
vi.mock('../node_modules/@payloadcms/next/dist/views/Versions/index.js', () => ({ VersionsView: 'div' }))

// Round 7a: facts are right before they go live, and a list says what stands in it.
let payload: Payload
let editor: Awaited<ReturnType<typeof staffBrowser>>
let admin: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  ;[editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
})
afterAll(() => payload.destroy())

const live = async (slug: string, id: string) => (await payload.db.pool.query(`SELECT * FROM ${slug.replaceAll('-', '_')} WHERE id = $1`, [id])).rows[0]
const refused = (body: { errors: { data?: { errors: { path: string; message: string }[] } }[] }) => body.errors[0].data?.errors.map((e) => [e.path, e.message])
// "Edit many" as Payload's drawer sends it: a form.
const editMany = (slug: string, ids: string[], data: object, draft = false) => {
  const form = new FormData()
  form.append('_payload', JSON.stringify(data))
  const request = new Request('http://x', { method: 'PATCH', body: form })
  return request.arrayBuffer().then((body) => call(editor, 'PATCH', `/${slug}?where[id][in]=${ids.join(',')}${draft ? '&draft=true' : ''}`, body, { 'content-type': request.headers.get('content-type')! }))
}

// [what is missing, collection, what the row has, the box, its words, what makes it right]
const HALF: [string, string, object, string, RegExp, object][] = [
  ['a course without a visa status', 'courses', { visaStatus: null }, 'visaStatus', /required/, { visaStatus: 'not_on_list' }],
  ['a course on the official list without the name of the list', 'courses', { visaStatus: 'on_list' }, 'visaListName', /name of the official list/, { visaListName: 'ILEP' }],
  ['a course on the official list with only spaces as its name', 'courses', { visaStatus: 'on_list', visaListName: '  ' }, 'visaListName', /name of the official list/, { visaStatus: 'adviser_checks' }],
  ['an Essentials entry without a link', 'essentials', { shortLink: null }, 'shortLink', /Choose the link/, { category: 'loans' }],
]
describe.each(HALF)('rows 20 and 27: %s', (_, slug, half, box, words, right) => {
  it('is free as a draft, refused at every way of publishing with the box to fill, and goes live when it is right', async () => {
    const data = { ...(await makeRow(payload, slug)), ...half }
    const made = await editor.send('POST', `/${slug}?draft=true`, data)
    expect(made.status).toBe(201)
    const { id } = made.body.doc as Doc
    const ways = [
      await editor.send('POST', `/${slug}`, { ...data, ...(slug === 'courses' && { slug: `c-${uid()}` }), _status: 'published' }),
      await editor.send('PATCH', `/${slug}/${id}`, { _status: 'published' }),
      await editor.send('PATCH', `/${slug}/${id}?draft=true`, { _status: 'published' }),
    ]
    for (const { status, body } of ways) expect([status, refused(body)]).toEqual([400, [[box, expect.stringMatching(words)]]])
    const many = await editMany(slug, [id], { _status: 'published' })
    expect([many.status, many.json.docs]).toEqual([400, []])
    expect(many.json.message).toMatch(slug === 'courses' ? /Visa (Status|List Name)$/ : /Short Link$/)
    expect((await live(slug, id))._status).toBe('draft')
    expect((await editor.send('PATCH', `/${slug}/${id}`, { ...right, _status: 'published' })).status).toBe(200)
    expect((await live(slug, id))._status).toBe('published')
    // The half version comes back as a draft only.
    const { docs } = await payload.findVersions({ collection: slug as 'courses', where: { parent: { equals: id } }, sort: 'createdAt' })
    expect((await editor.send('POST', `/${slug}/versions/${docs[0].id}?draft=true`)).status).toBe(200)
    const back = await editor.send('PATCH', `/${slug}/${id}`, { _status: 'published' })
    expect([back.status, refused(back.body)]).toEqual([400, [[box, expect.stringMatching(words)]]])
  })

  it('that was live before the rule stays live, and "Unpublish" still takes it off', async () => {
    const { id } = await publish(payload, slug)
    await payload.db.pool.query(`UPDATE ${slug} SET ${Object.keys(half).map((name) => `${name === 'shortLink' ? 'short_link_id' : name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)} = NULL`)} WHERE id = $1`, [id])
    expect((await live(slug, id))._status).toBe('published')
    expect((await editor.send('PATCH', `/${slug}/${id}`, { _status: 'draft' })).status).toBe(200)
    expect((await live(slug, id))._status).toBe('draft')
  })
})

it('the loader: a course on the list without its name is not published, and the report names the box', async () => {
  const key = uid()
  const source = { sourceUrl: 'https://s.test.invalid', checkedOn: '2026-12-01T12:00:00.000Z' }
  const sheet = {
    problems: [], blanks: [], skipped: [], stop: false,
    partners: [{ name: `L ${key}`, row: 2, data: { name: `L ${key}`, slug: `l-${key}`, website: 'https://l.test.invalid', ...source }, campuses: [], offerings: [], courses: [{ title: 'T', row: 2, data: { title: 'T', slug: 't', level: 'master', officialUrl: 'https://l.test.invalid/t', visaStatus: 'on_list', ...source } }] }],
  } as unknown as Sheet
  const [first] = await loadSheet(payload, sheet, { publish: true })
  expect(first.error).toMatch(/courses\.csv row 2 \(T\).*Visa List Name/)
  expect((await loadSheet(payload, sheet))[0]).toMatchObject({ counts: { created: 2 } })
})

it('B13 "Edit many" says why rows were refused, each reason once; the lists that show reasons by themselves keep Payload\'s message', async () => {
  const college = async () => {
    const partner = (await publish(payload, 'partners')).id
    return { course: (await publish(payload, 'courses', { partner })).id, campus: (await publish(payload, 'campuses', { partner })).id }
  }
  const [a, b] = [await college(), await college()]
  const ids: string[] = []
  for (const intakeMonth of [1, 5, 9]) ids.push((await op(payload, 'create', 'offerings', { ...(await makeRow(payload, 'offerings')), course: a.course, campus: a.campus, intakeMonth, _status: 'published' })).id)
  const many = await editMany('offerings', ids, { campus: b.campus })
  expect(many.status).toBe(400)
  expect(many.json.message).toBe('Unable to update 3 out of 3 Intakes. This campus belongs to another college than the course. A change of college that waits in a draft counts too.')
  const plain = await call(editor, 'PATCH', `/offerings?where[id][in]=${ids.join(',')}`, JSON.stringify({ campus: b.campus }), { 'content-type': 'application/json' })
  expect(plain.json.message).toBe('Unable to update 3 out of 3 Intakes.')
  const good = await editMany('offerings', ids, { feeEuCents: 5 })
  expect([good.status, good.json.docs.length]).toEqual([200, 3])
  // A fault of ours stays what it was: no words of the database on the screen.
  const broken = await editMany('offerings', ids.slice(0, 1), { campus: uid() })
  expect(broken.json.message).not.toMatch(/insert|update "|violates|constraint|offerings_/i)
})

describe('C6 and B15: an intake has a name', () => {
  it('course, college, month and year, also in a draft and after a change; it is found and sorted by the course', async () => {
    const [title, name] = [`Name ${uid()}`, `College ${uid()}`]
    const partner = (await publish(payload, 'partners', { name })).id
    const course = (await publish(payload, 'courses', { partner, title })).id
    const campus = (await publish(payload, 'campuses', { partner })).id
    const make = (intakeMonth: number) => makeRow(payload, 'offerings').then((row) => op(payload, 'create', 'offerings', { ...row, course, campus, intakeMonth }, { draft: true })).then((r) => r.id)
    const [jan, sep] = [await make(1), await make(9)]
    const names = async (query: string) => (await editor.send('GET', `/offerings?depth=0&draft=true&limit=10&select[label]=true&${query}`)).body.docs.map((d: { label: string }) => d.label)
    const found = await names(`where[label][like]=${title.toUpperCase()}&sort=label`)
    expect(found.sort()).toEqual([`${title}, ${name}, January 2027`, `${title}, ${name}, September 2027`])
    await op(payload, 'update', 'courses', { title: `${title} B` }, { id: course, draft: true })
    expect(await names(`where[id][equals]=${sep}`)).toEqual([`${title} B, ${name}, September 2027`])
    // On the page of one intake, which does not ask for it by name: without the college.
    expect((await editor.send('GET', `/offerings/${jan}?draft=true&depth=0`)).body.label).toBe(`${title} B, January 2027`)
    const empty = (await op(payload, 'create', 'offerings', { currency: 'EUR' }, { draft: true })).id
    expect(await names(`where[id][equals]=${empty}`)).toEqual(['No course yet'])
  })
})

describe('B11 a date in another shape, by the API', () => {
  const BAD: unknown[] = ['07/06/2027', '7 Jun 2027', 'June 2027', 5, 0, -1, 1_800_000_000_000, '275760-01-01T00:00:00.000Z', '+275760-09-13T00:00:00.000Z', '-000001-01-01T00:00:00.000Z', '0000-01-01', '2027']
  it.each(['', '?draft=true'])('is a 400 with words, never another day and never an error of the server (%s)', async (query) => {
    const { id } = await publish(payload, 'offerings')
    for (const applicationDeadline of BAD) {
      const { status, body } = await editor.send('PATCH', `/offerings/${id}${query}`, { applicationDeadline })
      expect([applicationDeadline, status]).toEqual([applicationDeadline, 400])
      expect(refused(body)?.[0][0]).toBe('applicationDeadline')
    }
    for (const good of ['2027-06-25', '2027-06-25T12:00:00.000Z', '2027-06-25T12:00:00+01:00', null]) expect((await editor.send('PATCH', `/offerings/${id}${query}`, { applicationDeadline: good })).status, String(good)).toBe(200)
  })
})

it('B20 two people who make the same intake at one moment: one is saved, the other reads the words', async () => {
  const same = { ...(await makeRow(payload, 'offerings')), _status: 'published' }
  const transactionID = (await payload.db.beginTransaction())!
  await op(payload, 'create', 'offerings', same, { req: { transactionID } } as never)
  const second = editor.send('POST', '/offerings', same)
  const waiting = async () => (await payload.db.pool.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`)).rows.length
  await vi.waitFor(async () => expect(await waiting()).toBe(1), 5000)
  await payload.db.commitTransaction(transactionID)
  const { status, body } = await second
  expect([status, body.errors[0].message]).toEqual([400, expect.stringMatching(/^This intake exists already/)])
})

it('B22 the notice of a shorter period names the box as the page does', async () => {
  const { status, body } = await admin.send('POST', '/globals/retention-settings', { leadsMonths: 6 })
  expect([status, body.errors[0].message]).toEqual([400, 'The following field is invalid: Rows to delete'])
})

describe('B23 a made-up text body', () => {
  const BODIES: unknown[] = [{ root: { children: 'x' } }, { root: 'x' }, { root: [] }, 'x', 5, [], { root: { ...rich().root, children: [null] } }, { root: { ...rich().root, children: [{ type: 'paragraph', children: 'x' }] } }, { root: { ...rich().root, children: [{ type: 5 }] } }]
  it.each(['', '?draft=true'])('is refused with words (%s)', async (query) => {
    const row = await makeRow(payload, 'guide-pages')
    const got: unknown[] = []
    for (const body of BODIES) got.push((await editor.send('POST', `/guide-pages${query}`, { ...row, slug: `g-${uid()}`, body, _status: query ? 'draft' : 'published' })).status)
    expect(got).toEqual(BODIES.map(() => 400))
  })
})

it('C23 a short link keeps every version', async () => {
  const { id } = await op(payload, 'create', 'short-links', { slug: `v-${uid()}`, targetUrl: 'https://v.test.invalid' })
  for (let i = 0; i < 101; i++) await op(payload, 'update', 'short-links', { urlTag: `t${i}` }, { id })
  expect((await payload.countVersions({ collection: 'short-links', where: { parent: { equals: id } } })).totalDocs).toBe(102)
})

it('the list of versions starts with a restored one, and a long history costs no more to open than in the order of Payload', async () => {
  const { id } = await publish(payload, 'scholarships', await makeRow(payload, 'scholarships'))
  const save = (title: string) => editor.send('PATCH', `/scholarships/${id}`, { title, _status: 'published' })
  for (const title of ['Second', 'Third']) expect((await save(title)).status).toBe(200)
  const list = async (more = '') => (await editor.send('GET', `/scholarships/versions?where[parent][equals]=${id}${more}`)).body.docs as { id: string; version: { title: string } }[]
  const [, second] = await list()
  expect(second.version.title).toBe('Second')
  expect((await editor.send('POST', `/scholarships/versions/${second.id}`)).status).toBe(200)
  const { NewestFirst } = await import('../src/components/SavedBy') // at the top it would load before the config
  const order = (searchParams?: object) => (NewestFirst({ searchParams } as never).props as { searchParams: { sort: string } }).searchParams.sort
  expect((await list(`&limit=2&sort=${order()}`)).map((v) => v.version.title)).toEqual(['Second', 'Third'])
  expect(order({ sort: 'updatedAt', page: '2' })).toBe('updatedAt') // a click on the head of a column still counts

  await copies(payload, '_scholarships_v', second.id, 2000, { created_at: `now() - n * interval '1 hour'`, updated_at: `now() - n * interval '1 hour'` })
  await payload.db.pool.query('ANALYZE _scholarships_v')
  const pages = async (more = '') => (await cost(payload, (await watch(payload, () => list(more))).queries)).pages
  const [now, before] = [await pages(`&sort=${order()}`), await pages()]
  expect(now, `${now} pages, ${before} in the old order`).toBeLessThanOrEqual(before + 10)
})
