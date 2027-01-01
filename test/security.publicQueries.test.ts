import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { PASSWORD, waiting } from './accounts.helpers'
import { offering, staffBrowser } from './applications.helpers'
import { publish, uid } from './facts.helpers'
import { images } from './fakeImages'
import { payloadInstance } from './helpers'
import { added, png, show } from './images.helpers'
import { checkAnswer } from './openapi'
import { document, make, ScholarshipsPage, withSettings, word } from './public.helpers'
import { accountBrowser, call, copies, watch, type Who } from './route.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// B1 and B2 of fix round 1: how much one request from outside may ask of the database, and that a POST cannot pose as a GET.
const MANY = 105 // more scholarships than one answer may hold
const MARK = `B1 ${word()}`
let payload: Payload
let restore: () => Promise<void>
let student: Awaited<ReturnType<typeof accountBrowser>>
const who = {} as Record<'a visitor' | 'a student' | 'a company person' | 'an Admin' | 'an Editor' | 'an Adviser', Who>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  student = await accountBrowser(payload)
  Object.assign(who, {
    'a visitor': null,
    'a student': student,
    'a company person': await accountBrowser(payload, 'company'),
    'an Admin': await staffBrowser(payload, 'admin'),
    'an Editor': await staffBrowser(payload, 'editor'),
    'an Adviser': await staffBrowser(payload, 'adviser'),
  })
  const one = await publish(payload, 'scholarships', { title: MARK, giver: 'government', partner: null })
  await copies(payload, 'scholarships', one.id, MANY - 1, { title: `'${MARK} ' || n` })
})
afterAll(async () => {
  await payload.db.pool.query('DELETE FROM scholarships WHERE title LIKE $1', [`${MARK}%`])
  await restore()
  await payload.destroy()
})
const OUTSIDE = ['a visitor', 'a student', 'a company person'] as const
const STAFF = ['an Admin', 'an Editor', 'an Adviser'] as const

const range = (n: number) => Array.from({ length: n }, (_, i) => i)
const not = (at: string, n: number, from = 0) => range(n).map((i) => `where${at}[${i + from}][title][not_equals]=x${i}`).join('&')
const json = (n: number) => `where=${encodeURIComponent(JSON.stringify({ or: range(n).map((i) => ({ title: { not_equals: `x${i}` } })) }))}`
const list = (n: number, value: (i: number) => string = (i) => `t${i}`, op = 'in') => range(n).map((i) => `where[title][${op}][${i}]=${value(i)}`).join('&')
const KEYS = ['title', 'giver', 'deadline', 'createdAt', 'updatedAt', 'id']
const text = (n: number) => 'a'.repeat(n)

// [what, at the limit, one past it]
const WHERE: [string, string, string][] = [
  ['conditions in `and`', not('[and]', 20), not('[and]', 21)],
  ['conditions in `or`', not('[or]', 20), not('[or]', 21)],
  ['conditions in several places, some deep', `${not('[and]', 9)}&${not('[and][9][or]', 10)}&where[title][not_equals]=y`, `${not('[and]', 9)}&${not('[and][9][or]', 5)}&${not('[and][9][or][5][and]', 6)}&where[title][not_equals]=y`],
  ['conditions, two to a field', `${not('[or]', 10)}&${range(10).map((i) => `where[or][${i}][title][exists]=true`).join('&')}`, `${not('[or]', 11)}&${range(11).map((i) => `where[or][${i}][title][exists]=true`).join('&')}`],
  ['conditions as JSON', json(20), json(21)],
  ['characters in `like`', `where[title][like]=${text(200)}`, `where[title][like]=${text(201)}`],
  ['characters in `equals`, inside `or` and `and`', `where[or][0][and][0][title][equals]=${text(200)}`, `where[or][0][and][0][title][equals]=${text(201)}`],
  ['characters in one value of a list', list(3, (i) => text(i ? 1 : 200)), list(3, (i) => text(i ? 1 : 201))],
  ['values of `in`', list(100), list(101)],
  ['values of `not_in`', list(100, undefined, 'not_in'), list(101, undefined, 'not_in')],
  ['values of `in`, inside `or`', list(100).replaceAll('where[', 'where[or][0]['), list(101).replaceAll('where[', 'where[or][0][')],
  // 199 and 201 characters, so this holds whether the text is counted as one value or as a list.
  ['values of `in` as text with commas', `where[title][in]=${Array(100).fill('a').join(',')}`, `where[title][in]=${Array(101).fill('a').join(',')}`],
]
const LIST: [string, string, string][] = [
  ...WHERE,
  ['sort keys as text', `sort=${KEYS.slice(0, 5).join(',')}`, `sort=${KEYS.join(',')}`],
  ['sort keys, turned round', `sort=${KEYS.slice(0, 5).map((k) => `-${k}`).join(',')}`, `sort=${KEYS.map((k) => `-${k}`).join(',')}`],
  ['sort keys as a list', KEYS.slice(0, 5).map((k) => `sort[]=${k}`).join('&'), KEYS.map((k) => `sort[]=${k}`).join('&')],
  ['sort keys as a list of texts', 'sort[0]=title,giver&sort[1]=deadline,createdAt,id', 'sort[0]=title,giver,id&sort[1]=deadline,createdAt,updatedAt'],
  ['rows', 'limit=100', 'limit=101'],
  ['links to follow', 'depth=2', 'depth=3'],
]
// Refused, and the table was not asked.
const refused = async (caller: Who, path: string, table: string, what: string) => {
  const { result, queries } = await watch(payload, () => call(caller, 'GET', path))
  expect(result.status, what).toBe(400)
  expect(queries.map((q) => q.text).filter((t) => t.includes(`"${table}"`)), `${what}: asked the table`).toEqual([])
}

describe.each(OUTSIDE)('B1 %s', (name) => {
  it.each(LIST)('a list: %s', async (_, most, more) => {
    expect((await call(who[name], 'GET', `/scholarships?${most}`)).status, 'at the limit').toBe(200)
    await refused(who[name], `/scholarships?${more}`, 'scholarships', 'past it')
  })

  it.each(WHERE)('a count: %s', async (_, most, more) => {
    expect((await call(who[name], 'GET', `/scholarships/count?${most}`)).status, 'at the limit').toBe(200)
    await refused(who[name], `/scholarships/count?${more}`, 'scholarships', 'past it')
  })

  it('far past the limits, and with a list too long for the parser to keep as a list', async () => {
    for (const q of ['limit=0', 'limit=1e9', 'limit=1000000', 'depth=10', 'depth=1e9', 'depth=9e-7', 'depth=1.5', list(1100), Array(300).fill('where[title][in][]=a').join('&'), not('[or]', 900)]) await refused(who[name], `/scholarships?${q}`, 'scholarships', q.slice(0, 60))
  })

  it('no way to write `limit` gives more than 100 rows or an error of ours', async () => {
    // `pagination=false` without a limit is how Payload spells "all rows", as `limit=0` is.
    for (const q of ['limit=-1', 'limit=abc', 'limit=', 'limit=%201000', 'limit=0x65', 'limit=100.5', 'limit=Infinity', 'limit[]=1000', 'limit[a]=1', 'limit=100&limit=200', 'limit=00', 'pagination=false', 'pagination=false&limit=', 'pagination=false&limit=-1']) {
      const { status, json } = await call(who[name], 'GET', `/scholarships?depth=0&${q}`)
      expect([200, 400], `${q} answered ${status}`).toContain(status)
      expect(json.docs?.length ?? 0, q).toBeLessThanOrEqual(100)
    }
  })

  // Payload's reader of filters stops after 1,000 parameters, and its settings pages read `depth` from the whole address.
  it('a limit cannot hide behind 1,000 other parameters, full or empty', async () => {
    for (const path of ['/scholarships', '/globals/site-settings', '/accounts/me'])
      for (const filler of ['x=1&', '&']) await refused(who[name], `${path}?${filler.repeat(1000)}depth=9`, 'scholarships', `${path} ${filler}`)
    expect((await call(who[name], 'GET', `/globals/site-settings?${'x=1&'.repeat(999)}depth=2`)).status, 'at the limit').toBe(200)
    await refused(who[name], `/globals/site-settings?${'x=1&'.repeat(999)}depth=9`, 'scholarships', 'the last parameter that is read')
  })

  it('a page that no list has is refused before the table is asked, and never an error of ours', async () => {
    for (const page of ['-1', '0', '1.5', '9e-7', 'Infinity', '1e99', '100001', '9223372036854775807', '', 'x']) await refused(who[name], `/scholarships?limit=10&page=${page}`, 'scholarships', `page ${page}`)
    expect((await call(who[name], 'GET', '/scholarships?limit=10&page=2')).json.docs).toHaveLength(10)
    expect((await call(who[name], 'GET', '/scholarships?limit=10&page=100000')).json.docs).toEqual([])
  })

  it('a made-up row in the address is never given back as ours', async () => {
    const { rows } = await payload.db.pool.query('SELECT id FROM scholarships WHERE title = $1', [MARK])
    const made = encodeURIComponent(JSON.stringify({ id: rows[0].id, title: 'MADE-UP' }))
    for (const path of [`/scholarships/${rows[0].id}`, `/scholarships/${uid()}`, '/scholarships', '/globals/site-settings']) for (const q of [`data=${made}`, 'data[title]=MADE-UP', 'data=']) {
      await refused(who[name], `${path}?${q}`, 'scholarships', `${path} ${q}`)
      expect((await call(who[name], 'GET', `${path}?${q}`)).text, `${path} ${q}`).not.toContain('MADE-UP')
    }
  })

  it('one row by its id: `depth` up to 2', async () => {
    const { rows } = await payload.db.pool.query('SELECT id FROM scholarships WHERE title = $1', [MARK])
    expect((await call(who[name], 'GET', `/scholarships/${rows[0].id}?depth=2`)).status).toBe(200)
    // Payload reads 9e-7 as 9: it takes the digits up to the first letter.
    for (const depth of ['3', '9e-7']) for (const path of [`/scholarships/${rows[0].id}`, '/globals/site-settings', '/accounts/me']) await refused(who[name], `${path}?depth=${depth}`, 'scholarships', `${path} ${depth}`)
  })

  it('changing or deleting by a filter is refused without a look at the table', async () => {
    for (const method of ['PATCH', 'DELETE'] as const) {
      const body = method === 'PATCH' ? JSON.stringify({ title: 'x' }) : undefined
      const { result, queries } = await watch(payload, () => call(who[name], method, `/scholarships?${not('[or]', 21)}`, body, { 'content-type': 'application/json' }))
      expect([400, 403], method).toContain(result.status) // both reasons hold
      expect(queries.filter((q) => q.text.includes('"scholarships"')), method).toEqual([])
    }
  })
})

describe("B1 a student's own lists", () => {
  // The only collection open to anybody outside that has a list joined to it.
  const joined = (n: number) => range(n).map((i) => `joins[history][where][and][${i}][toStatus][not_equals]=closed`).join('&')
  const own = (n: number) => range(n).map((i) => `where[and][${i}][courseTitle][not_equals]=x${i}`).join('&')
  it.each([
    ['conditions in the join', joined(20), joined(21)],
    ['conditions of both together', `${own(10)}&${joined(10)}`, `${own(10)}&${joined(11)}`],
    ['characters in the join', `joins[history][where][toStatus][not_equals]=${text(200)}`, `joins[history][where][toStatus][not_equals]=${text(201)}`],
    ['values in the join', range(100).map((i) => `joins[history][where][toStatus][not_in][${i}]=s${i}`).join('&'), range(101).map((i) => `joins[history][where][toStatus][not_in][${i}]=s${i}`).join('&')],
    ['rows of the join', 'joins[history][limit]=100', 'joins[history][limit]=101'],
    ['sort keys of the join', 'joins[history][sort]=createdAt', 'joins[history][sort]=createdAt,-createdAt,id,-id,toStatus,fromStatus'],
  ])('%s', async (_, most, more) => {
    expect((await call(student, 'GET', `/applications?${most}`)).status, 'at the limit').toBe(200)
    await refused(student, `/applications?${more}`, 'applications', 'past it')
  })

  it('all rows of the join, and the same for one application', async () => {
    await refused(student, '/applications?joins[history][limit]=0', 'applications', 'limit 0')
    const id = await student.person.start()
    expect((await call(student, 'GET', `/applications/${id}?joins[history][limit]=100`)).status).toBe(200)
    for (const q of ['joins[history][limit]=0', 'joins[history][limit]=101', joined(21), 'depth=3']) await refused(student, `/applications/${id}?${q}`, 'applications', q.slice(0, 40))
  })

  it('openapi.json says that these lists can answer 400', async () => {
    for (const path of ['/saved-items?limit=101', '/applications?limit=101']) {
      const { status, json } = await call(student, 'GET', path)
      expect(status, path).toBe(400)
      checkAnswer('GET', path, status, json)
    }
  })
})

describe('B1 what has to go on working', () => {
  it.each(STAFF)('%s may ask past every limit', async (name) => {
    for (const [what, , more] of LIST) expect((await call(who[name], 'GET', `/scholarships?${more}`)).status, what).toBe(200)
    const all = await call(who[name], 'GET', '/scholarships?limit=0&depth=0')
    expect(all.json.docs.length).toBeGreaterThanOrEqual(MANY)
  })

  it('our own pages still read whole lists', async () => {
    const page = await document(ScholarshipsPage)
    expect(page.split(MARK).length - 1).toBeGreaterThanOrEqual(MANY)
  })

  it('a full list with its links followed two deep', async () => {
    // Payload fetches the linked rows with searches of its own inside the request, which are not the visitor's.
    const id = await offering(payload)
    const made = await copies(payload, 'offerings', id, 100, { intake_year: '2060 + n / 12', intake_month: 'n % 12 + 1', created_at: 'now()' })
    try {
      for (const name of OUTSIDE) {
        const { status, json } = await call(who[name], 'GET', '/offerings?limit=100&depth=2')
        expect([status, json.docs.length]).toEqual([200, 100])
        const mine = json.docs.find((d: { id: string }) => made.includes(d.id))
        expect(mine.course.partner.website, 'two links away').toMatch(/^https:/)
      }
    } finally {
      await payload.db.pool.query('DELETE FROM offerings WHERE id = ANY($1)', [made])
    }
  })

  it('a student with 101 saved courses downloads all of them, with their titles', async () => {
    const first = await publish(payload, 'courses', { title: MARK })
    const ids = await copies(payload, 'courses', first.id, 101, { slug: `'b1-${uid()}-' || n` })
    const { person } = student
    try {
      await payload.db.pool.query('INSERT INTO saved_items (account_id, course_id) SELECT $1, unnest($2::uuid[])', [person.id, ids])
      const { status, json } = await call(student, 'POST', '/accounts/export', JSON.stringify({ format: 'json', currentPassword: PASSWORD }), { 'content-type': 'application/json' })
      expect(status).toBe(200)
      expect(JSON.stringify(json).split(MARK).length - 1).toBe(101)
    } finally {
      await payload.db.pool.query('DELETE FROM saved_items WHERE account_id = $1', [person.id])
      await payload.db.pool.query('DELETE FROM courses WHERE id = ANY($1)', [ids])
    }
  })

  it('saving, starting an application, the search and a counted link', async () => {
    const w = word()
    const partner = await make(payload, 'partners', { name: `Uni ${w}`, slug: `u-${w}`, website: 'https://u.test.invalid' })
    const course = await make(payload, 'courses', { partner: partner.id, title: `Course ${w}`, slug: `c-${w}`, level: 'master', visaStatus: 'adviser_checks', officialUrl: 'https://u.test.invalid/c' })
    await payload.create({ collection: 'short-links', data: { slug: `go-${w}`, targetUrl: 'https://u.test.invalid/start', kind: 'partner_course', course: course.id } })
    const post = (path: string, body: object) => call(student, 'POST', path, JSON.stringify(body), { 'content-type': 'application/json' })
    expect((await post('/saved-items/save', { course: course.id })).status).toBe(200)
    expect((await post('/applications/start', { offering: await offering(payload) })).status).toBe(200)
    expect((await call(null, 'GET', `/search?q=${w}`)).json.hits).toHaveLength(2)
    expect((await call(null, 'GET', `/go/go-${w}`)).headers.get('location')).toBe('https://u.test.invalid/c') // the course's own address, not the link's copy (S2)
  })
})

describe('B2 a POST that says it is a GET', () => {
  const HEADERS = ['X-HTTP-Method-Override', 'X-Payload-HTTP-Method-Override']
  const FORM = { 'content-type': 'application/x-www-form-urlencoded' }
  let file = ''
  let go = ''
  beforeAll(async () => {
    const doc = await added(who['an Editor']!, { data: await png() })
    await show(payload, doc.id) // everybody may open this one, so only the header can be the reason
    file = doc.filename
    go = `b2-${word()}`
    await payload.create({ collection: 'short-links', data: { slug: go, targetUrl: 'https://x.test.invalid/', kind: 'essentials' } })
  })
  const targets = (): [string, string, object][] => [
    ['/scholarships', 'limit=1', { limit: 1 }],
    ['/scholarships/count', '', {}],
    ['/media', 'limit=1', {}],
    [`/media/file/${file}`, '', {}],
    ['/search', 'q=data', { q: 'data' }],
    [`/go/${go}`, '', {}],
    ['/accounts/me', '', {}],
    ['/globals/site-settings', 'depth=0', {}],
    ['/nothing-here', '', {}],
  ]

  it.each(OUTSIDE)('is refused for %s, for every address, whatever the body, and nothing is read or counted', async (name) => {
    for (const header of HEADERS) {
      for (const [path, query, data] of targets()) {
        for (const [kind, body, type] of [['a form', query, FORM], ['JSON', JSON.stringify(data), { 'content-type': 'application/json' }], ['no body', undefined, {}]] as const) {
          const { result, queries } = await watch(payload, () => call(who[name], 'POST', path, body, { ...type, [header]: 'GET' }))
          const what = `${header} ${path} with ${kind}`
          expect(result.status, what).toBe(400)
          expect(queries.map((q) => q.text).filter((t) => /"(scholarships|media|partners|short_links|site_settings)"|click_daily|websearch/.test(t)), what).toEqual([])
        }
      }
    }
    expect((await payload.db.pool.query('SELECT 1 FROM click_daily c JOIN short_links l ON l.id = c.short_link_id WHERE l.slug = $1', [go])).rowCount).toBe(0)
  })

  it('in any other spelling it is never answered as a GET either', async () => {
    // The names of headers have no case. The value has, and Payload takes only capitals.
    for (const header of HEADERS)
      for (const value of ['get', 'Get', ' GET ', 'GET, GET'])
        for (const [path, query] of targets()) {
          const { status, bytes } = await call(null, 'POST', path, query, { ...FORM, [header.toLowerCase()]: value })
          expect(status, `${value} ${path}`).toBeGreaterThanOrEqual(400)
          expect(status, `${value} ${path}`).toBeLessThan(500)
          expect(bytes.equals(images.get(file)!.body), `${value} ${path}`).toBe(false)
        }
  })

  // As node_modules/@payloadcms/ui/dist/fields/Relationship/Input.js sends them: the first page of choices, and the chosen ones.
  const encoded = (pairs: [string, string][]) => pairs.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&')
  it.each(STAFF)('stays for %s: the relationship and upload fields of /admin ask that way', async (name) => {
    const partner = await publish(payload, 'partners', { name: `Rel ${word()}` })
    const choices = encoded([['depth', '0'], ['draft', 'true'], ['limit', '10'], ['page', '1'], ['select[name]', 'true'], ['sort', 'id'], ['where[and][0][id][not_in][0]', uid()], ['where[and][1][name][like]', partner.name as string]])
    const chosen = encoded([['depth', '0'], ['draft', 'true'], ['limit', '150'], ['select[name]', 'true'], ...range(150).map((i): [string, string] => [`where[id][in][${i}]`, i ? uid() : partner.id])])
    for (const header of HEADERS)
      for (const body of [choices, chosen]) {
        const { status, json } = await call(who[name], 'POST', '/partners', body, { ...FORM, [header]: 'GET', 'accept-language': 'en' })
        expect(status).toBe(200)
        expect(json.docs.map((d: { name: string }) => d.name)).toEqual([partner.name])
      }
  })

  it('an ordinary POST is untouched, with JSON, with a file, and to an address that takes none', async () => {
    const doc = await make(payload, 'scholarships', { title: `S ${word()}`, giver: 'government' })
    expect((await call(student, 'POST', '/saved-items/save', JSON.stringify({ scholarship: doc.id }), { 'content-type': 'application/json' })).status).toBe(200)
    const form = new FormData()
    form.append('file', new File([new Uint8Array(await png())], `${word()}.png`, { type: 'image/png' }))
    form.append('_payload', JSON.stringify({ alt: 'Logo' }))
    expect((await call(who['an Editor'], 'POST', '/media', form)).status).toBe(201)
    expect((await call(null, 'POST', '/scholarships', '{}', { 'content-type': 'application/json' })).status).toBe(403)
  })
})
