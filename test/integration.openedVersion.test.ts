import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fakeMail, waiting } from './accounts.helpers'
import { staffBrowser, whileHeld } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { op, publish, uid } from './facts.helpers'
import { payloadInstance } from './helpers'
import { BY_HAND, CONTENT, GLOBALS, WORDS, bodyFor, newRow, openPage, saveOn, type Place } from './openedVersion.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

// F3: a save from a page that was opened before somebody else's save is refused. The page sends the `updatedAt` it was
// opened with as `openedVersion`. Here through the REST routes, as two people with two browsers.
let payload: Payload
let mail: ReturnType<typeof fakeMail>
type Person = Awaited<ReturnType<typeof staffBrowser>>
let one: Person
let two: Person
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  ;[one, two] = [await staffBrowser(payload, 'admin'), await staffBrowser(payload, 'admin')]
})
afterAll(async () => {
  await q(payload, 'DELETE FROM retention_settings') // a period left here changes what the jobs of later files delete
  await payload.destroy()
})

const refused = (res: { status: number; body: { errors?: { message: string }[] } }, label = '') => {
  expect(res.status, `${label} ${JSON.stringify(res.body)}`).toBe(409)
  for (const words of WORDS) expect(res.body.errors?.[0]?.message, label).toMatch(words)
}
const saved = (res: { status: number; body: unknown }, label = '') => expect(res.status, `${label} ${JSON.stringify(res.body)}`).toBe(200)

describe.each([...CONTENT, ...BY_HAND])('%s', (slug) => {
  it('a save from an older page is refused with words and changes nothing; after a reload it goes through', async () => {
    const place = await newRow(payload, slug)
    const [mine, theirs] = [await openPage(one, place), await openPage(two, place)]
    expect(mine).toBeTruthy()
    saved(await saveOn(two, place, 'theirs', theirs), 'the first')
    const versions = CONTENT.includes(slug as never) && (await one.send('GET', `/${slug}/versions?where[parent][equals]=${place.id}`)).body.totalDocs
    refused(await saveOn(one, place, 'mine', mine))
    const now = await one.send('GET', `${place.path}?draft=true&depth=0`)
    expect(now.body[place.field]).toBe(bodyFor(place, 'theirs')[place.field])
    if (versions) expect((await one.send('GET', `/${slug}/versions?where[parent][equals]=${place.id}`)).body.totalDocs).toBe(versions)
    saved(await saveOn(one, place, 'mine', await openPage(one, place)), 'after a reload')
  })

  it('own saves one after another on the same page work, each with what the last answer said', async () => {
    const place = await newRow(payload, slug)
    let opened = await openPage(one, place)
    for (const word of ['a', 'b', 'c']) {
      const res = await saveOn(one, place, word, opened)
      saved(res, word)
      opened = res.body.doc.updatedAt
    }
  })

  it('two at the same moment, on two connections: exactly one is saved', async () => {
    const place = await newRow(payload, slug)
    const opened = await openPage(one, place)
    const answers = await whileHeld(payload, [`SELECT 1 FROM ${place.table} WHERE id = $1 FOR UPDATE`, place.id!], () =>
      Promise.all([saveOn(one, place, 'mine', opened), saveOn(two, place, 'theirs', opened)]),
    )
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    refused(answers.find((a) => a.status === 409)!)
    const won = answers[0].status === 200 ? 'mine' : 'theirs'
    expect((await one.send('GET', `${place.path}?draft=true&depth=0`)).body[place.field]).toBe(bodyFor(place, won)[place.field])
  })
})

describe.each(GLOBALS)('%s', (slug) => {
  const place: Place = { path: `/globals/${slug}`, table: slug.replace('-', '_'), field: slug === 'site-settings' ? 'companyName' : 'signinLogMonths', id: null }
  // An Admin may only make a period longer without typing a number, so each word is a longer one.
  const word = (n: number) => (slug === 'site-settings' ? `name ${n}` : 12 + n)
  const save = (who: Person, n: number, opened?: unknown) => who.send('POST', `${place.path}?depth=0`, { [place.field]: word(n), ...(opened !== undefined && { openedVersion: opened }) })

  it('the same: refused with words, nothing changed, own saves work, and of two at one moment one wins', async () => {
    saved(await save(one, 1))
    const opened = await openPage(one, place)
    const res = await save(two, 2, opened)
    saved(res)
    refused(await save(one, 3, opened))
    expect((await one.send('GET', `${place.path}?depth=0`)).body[place.field]).toBe(word(2))
    const again = await save(two, 3, res.body.result.updatedAt)
    saved(again, 'an own save after an own save')
    const both = await Promise.all([save(one, 4, again.body.result.updatedAt), save(two, 5, again.body.result.updatedAt)])
    expect(both.map((a) => a.status).sort()).toEqual([200, 409])
    saved(await save(one, 6), 'a save without the value works as before')
  })

  it('opened before anybody ever saved it ("none"): the second save is refused', async () => {
    const lists = slug === 'site-settings' ? await q(payload, 'SELECT * FROM site_settings_application_statuses') : []
    await q(payload, `DELETE FROM ${place.table}`)
    try {
      expect(await openPage(one, place), 'nothing to say when it was changed').toBe('none')
      saved(await save(two, 7, 'none'), 'the very first save')
      refused(await save(one, 8, 'none'))
    } finally {
      // The next files on this database find the statuses as the migrations made them, and no periods of their own.
      await q(payload, `DELETE FROM ${place.table}`)
      const applicationStatuses = lists.sort((a, b) => a._order - b._order).map((s) => ({ key: s.key, label: s.label, isClosing: s.is_closing, defaultOutcome: s.default_outcome }))
      if (lists.length) saved(await one.send('POST', `${place.path}?depth=0`, { applicationStatuses }))
    }
  })
})

describe('draft and publish', () => {
  const MODES = ['draft', 'published'] as const
  for (const slug of ['partners', 'pages'] as const)
    for (const first of MODES)
      for (const second of MODES)
        for (const start of MODES)
          it(`${slug}, ${start} at first: a ${first} save by one, then a ${second} save by the other`, async () => {
            const place = await newRow(payload, slug, start)
            const opened = await openPage(one, place)
            saved(await saveOn(two, place, 'theirs', opened, first))
            refused(await saveOn(one, place, 'mine', opened, second))
            const answer = await saveOn(two, place, 'more', await openPage(two, place), second)
            saved(answer)
          })

  it.each([
    ['draft', 'draft'],
    ['draft', 'published'],
    ['published', 'draft'],
  ] as const)('a %s and a %s save at the same moment: one wins', async (a, b) => {
    const place = await newRow(payload, 'courses')
    const opened = await openPage(one, place)
    const answers = await whileHeld(payload, ['SELECT 1 FROM courses WHERE id = $1 FOR UPDATE', place.id!], () =>
      Promise.all([saveOn(one, place, 'mine', opened, a), saveOn(two, place, 'theirs', opened, b)]),
    )
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409])
  })

  it('twelve at once: one', async () => {
    const place = await newRow(payload, 'courses')
    const opened = await openPage(one, place)
    const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => saveOn(i % 2 ? one : two, place, `n${i}`, opened, i % 3 ? 'draft' : 'published')))
    expect(answers.map((r) => r.status).sort()).toEqual([200, ...Array(11).fill(409)])
  })
})

// The panel sends these requests itself, without the value. The page then holds what the answer says.
describe('the same page after', () => {
  it('Save Draft, Publish, Unpublish and Revert to published', async () => {
    const place = await newRow(payload, 'partners')
    let opened = await openPage(one, place)
    const step = async (label: string, res: Promise<{ status: number; body: { doc: { updatedAt: string } } }>) => {
      const answer = await res
      saved(answer, label)
      opened = answer.body.doc.updatedAt
      const own = await saveOn(one, place, `after ${label}`, opened, 'draft')
      saved(own, `a save after ${label}`)
      opened = own.body.doc.updatedAt
    }
    await step('a draft', saveOn(one, place, 'x', opened, 'draft'))
    await step('publish', saveOn(one, place, 'y', opened, 'published'))
    await step('unpublish', one.send('PATCH', `${place.path}?depth=0`, { _status: 'draft' }))
    await step('publish again', saveOn(one, place, 'z', opened, 'published'))
    const live = (await one.send('GET', `${place.path}?depth=0`)).body
    await step('revert to published', one.send('PATCH', `${place.path}?depth=0`, live))
  })

  it('Restore, as a draft too, and what was open before the restore is old', async () => {
    const place = await newRow(payload, 'partners')
    saved(await saveOn(one, place, 'x', await openPage(one, place)))
    const [version] = (await one.send('GET', `/partners/versions?where[parent][equals]=${place.id}&sort=createdAt`)).body.docs
    for (const query of ['', '?draft=true']) {
      const old = await openPage(two, place)
      expect((await one.send('POST', `/partners/versions/${version.id}${query}`)).status).toBe(200)
      refused(await saveOn(two, place, 'old page', old), query)
      saved(await saveOn(one, place, 'after the restore', await openPage(one, place)), query)
    }
  })

  it('Invite to an account: the quote as it is after the invite can be saved, and keeps its company', async () => {
    const quote = await newQuote(payload)
    const place: Place = { path: `/quote-requests/${quote.id}`, table: 'quote_requests', field: 'companyNote', id: quote.id }
    saved(await saveOn(one, place, 'before', await openPage(one, place)))
    const invited = await one.send('POST', '/company-members/invite-from-quote', { quote: quote.id })
    saved(invited)
    saved(await saveOn(one, place, 'after', await openPage(one, place)))
    expect((await q(payload, 'SELECT company_id FROM quote_requests WHERE id = $1', [quote.id]))[0].company_id).toBe(invited.body.company)
  })
})

describe('saves without the value work as today', () => {
  it('REST, "Edit many", server code and a restore, right after somebody else saved', async () => {
    const place = await newRow(payload, 'partners')
    saved(await saveOn(two, place, 'theirs', await openPage(two, place)))
    saved(await saveOn(one, place, 'rest'))
    const other = await newRow(payload, 'partners')
    const many = await one.send('PATCH', `/partners?where[id][in][0]=${place.id}&where[id][in][1]=${other.id}&depth=0`, { sourceUrl: 'https://many.test.invalid' })
    saved(many)
    expect(many.body.docs).toHaveLength(2)
    expect(many.body.errors).toEqual([])
    expect((await op(payload, 'update', 'partners', { sourceUrl: 'https://code.test.invalid' }, { id: place.id! })).sourceUrl).toBe('https://code.test.invalid')
    const quote = await newRow(payload, 'quote-requests')
    saved(await saveOn(one, quote, 'rest'))
  })
})

// F4: a save by staff keeps the old value of what staff cannot change, and must not write it back over a newer one.
describe('a save by staff while an invite or the nightly job writes the same row', () => {
  const company = async () => (await q(payload, `INSERT INTO companies (name) VALUES ('Race Ltd') RETURNING id`))[0].id as string
  const lock = (table: string, id: string): [string, string] => [`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, id]
  const WHEN = '2026-12-10T12:00:00.000Z'

  it('a quote keeps the company it was given meanwhile, for each person who may save and for the whole form', async () => {
    const sales = await staffBrowser(payload, 'sales')
    for (const who of [sales, one])
      for (const whole of [false, true]) {
        const { id } = await newQuote(payload)
        const to = await company()
        const form = whole ? (await who.send('GET', `/quote-requests/${id}?depth=0`)).body : {}
        const res = await whileHeld(payload, lock('quote_requests', id), () => who.send('PATCH', `/quote-requests/${id}?depth=0`, { ...form, companyNote: 'A note', status: 'contacted' }), [
          [`UPDATE quote_requests SET company_id = '${to}' WHERE id = $1`, id],
        ])
        saved(res)
        const [row] = await q(payload, 'SELECT company_id, company_note, status, acted_on FROM quote_requests WHERE id = $1', [id])
        expect(row).toMatchObject({ company_id: to, company_note: 'A note', status: 'contacted' })
        expect(row.acted_on).not.toBeNull()
        expect(res.body.doc.company, 'the answer says it too').toBe(to)
      }
  })

  it('a quote keeps the day it was first acted on', async () => {
    const { id } = await newQuote(payload)
    const res = await whileHeld(payload, lock('quote_requests', id), () => one.send('PATCH', `/quote-requests/${id}?depth=0`, { status: 'won' }), [
      [`UPDATE quote_requests SET status = 'contacted', acted_on = '${WHEN}' WHERE id = $1`, id],
    ])
    saved(res)
    const now = async () => (await q(payload, 'SELECT status, acted_on FROM quote_requests WHERE id = $1', [id]))[0]
    expect(await now()).toEqual({ status: 'won', acted_on: new Date(WHEN) })
    // A note alone leaves it too, and going back to new still clears it.
    saved(await one.send('PATCH', `/quote-requests/${id}?depth=0`, { companyNote: 'x' }))
    expect((await now()).acted_on).toEqual(new Date(WHEN))
    saved(await one.send('PATCH', `/quote-requests/${id}?depth=0`, { status: 'new' }))
    expect(await now()).toEqual({ status: 'new', acted_on: null })
  })

  it('a company keeps its main contact and the day it became empty, set or cleared meanwhile', async () => {
    const { admin } = await newCompany(payload, mail, one)
    for (const [set, expected] of [
      [`main_contact_account_id = '${admin.id}', empty_since = '${WHEN}'`, { main_contact_account_id: admin.id, empty_since: new Date(WHEN) }],
      ['main_contact_account_id = NULL, empty_since = NULL', { main_contact_account_id: null, empty_since: null }],
    ] as const) {
      const id = await company()
      if (!expected.empty_since) await q(payload, `UPDATE companies SET main_contact_account_id = '${admin.id}', empty_since = '${WHEN}' WHERE id = $1`, [id])
      saved(await whileHeld(payload, lock('companies', id), () => one.send('PATCH', `/companies/${id}?depth=0`, { name: 'New name', blocked: true }), [[`UPDATE companies SET ${set} WHERE id = $1`, id]]))
      const [row] = await q(payload, 'SELECT name, blocked, main_contact_account_id, empty_since FROM companies WHERE id = $1', [id])
      expect(row).toEqual({ name: 'New name', blocked: true, ...expected })
    }
  })

  it('a quote or company that is deleted meanwhile does not come back', async () => {
    for (const [slug, table, id] of [
      ['quote-requests', 'quote_requests', (await newQuote(payload)).id],
      ['companies', 'companies', await company()],
    ]) {
      const res = await whileHeld(payload, lock(table, id), () => one.send('PATCH', `/${slug}/${id}?depth=0`, slug === 'companies' ? { name: 'Back' } : { companyNote: 'Back' }), [[`DELETE FROM ${table} WHERE id = $1`, id]])
      expect(res.status, slug).not.toBe(200)
      expect(await q(payload, `SELECT 1 FROM ${table} WHERE id = $1`, [id])).toEqual([])
    }
  })
})

it('a row that does not exist is still 404, with the value or without', async () => {
  for (const slug of ['partners', 'quote-requests', 'companies']) for (const more of [{}, { openedVersion: new Date().toISOString() }]) expect((await one.send('PATCH', `/${slug}/${uid()}`, more)).status, slug).toBe(404)
})

it('a refused publish changes nothing on the live row', async () => {
  const p = await publish(payload, 'partners')
  const place: Place = { path: `/partners/${p.id}`, table: 'partners', field: 'sourceUrl', id: p.id }
  const opened = await openPage(one, place)
  saved(await saveOn(two, place, 'theirs', opened))
  refused(await saveOn(one, place, 'mine', opened))
  expect((await q(payload, 'SELECT source_url FROM partners WHERE id = $1', [p.id]))[0].source_url).toBe(bodyFor(place, 'theirs').sourceUrl)
})
