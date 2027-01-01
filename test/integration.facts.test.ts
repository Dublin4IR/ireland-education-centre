import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { DUE, FACTS, admin, editor, makeRow, op, publish } from './facts.helpers'
import { payloadInstance } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const as = (user: unknown, rest = {}) => ({ user, overrideAccess: false, ...rest })
const live = async (table: string, id: string) =>
  (await payload.db.pool.query(`SELECT * FROM "${table.replaceAll('-', '_')}" WHERE id = $1`, [id])).rows[0]

describe.each(FACTS)('%s', (slug) => {
  it('needs a source and a checked date to publish, not to save a draft', async () => {
    const row = await makeRow(payload, slug)
    for (const missing of [{ sourceUrl: undefined }, { checkedOn: undefined }, { sourceUrl: 'http://a.test.invalid' }, { checkedOn: '2999-01-01T12:00:00.000Z' }])
      await expect(op(payload, 'create', slug, { ...row, ...missing, _status: 'published' }, as(editor())), JSON.stringify(missing)).rejects.toThrow(/invalid/i)

    const draft = await op(payload, 'create', slug, { ...row, sourceUrl: undefined, checkedOn: undefined }, as(editor(), { draft: true }))
    expect(draft._status).toBe('draft')
    expect(draft.reviewDue ?? null).toBeNull()
    // Publishing the saved draft, plainly or through ?draft=true, still needs both.
    for (const viaDraft of [false, true])
      await expect(op(payload, 'update', slug, { _status: 'published' }, as(editor(), { id: draft.id, draft: viaDraft }))).rejects.toThrow(/invalid/i)
    expect((await live(slug, draft.id))._status).toBe('draft')

    const done = await op(payload, 'update', slug, { sourceUrl: row.sourceUrl, checkedOn: row.checkedOn, _status: 'published' }, as(editor(), { id: draft.id }))
    expect(done._status).toBe('published')
    expect(done.reviewDue).toBe(slug === 'cost-figures' ? '2027-03-01T12:00:00.000Z' : DUE)
  })
})

it('creating with draft=true and status published saves a draft', async () => {
  const d = await op(payload, 'create', 'essentials', { category: 'bank', _status: 'published' }, as(editor(), { draft: true }))
  expect((await live('essentials', d.id))._status).toBe('draft')
})

it('reviewDue is worked out on every save and cannot be set by hand', async () => {
  const forged = '2099-01-01T00:00:00.000Z'
  const c = await op(payload, 'create', 'essentials', { ...(await makeRow(payload, 'essentials')), reviewDue: forged, _status: 'published' }, as(admin()))
  expect(c.reviewDue).toBe(DUE)
  expect((await op(payload, 'update', 'essentials', { reviewDue: forged }, as(admin(), { id: c.id }))).reviewDue).toBe(DUE)
  expect((await op(payload, 'update', 'essentials', { reviewDue: forged }, { id: c.id, overrideAccess: true })).reviewDue).toBe(DUE)
  // A partial save uses the stored checked date.
  expect((await op(payload, 'update', 'essentials', { reviewEveryMonths: 1 }, as(admin(), { id: c.id }))).reviewDue).toBe('2027-01-01T12:00:00.000Z')
})

it('restoring an old version without a source cannot publish it', async () => {
  const d = await op(payload, 'create', 'essentials', { category: 'bank', provider: 'B' }, { draft: true })
  const { docs } = await payload.findVersions({ collection: 'essentials', where: { parent: { equals: d.id } } })
  await expect(payload.restoreVersion({ collection: 'essentials', id: docs[0].id, overrideAccess: true })).rejects.toThrow(/invalid/i)
  expect((await live('essentials', d.id))._status).toBe('draft')
})

it('keeps versions', async () => {
  const p = await publish(payload, 'partners')
  await op(payload, 'update', 'partners', { name: 'Renamed' }, { id: p.id })
  expect((await payload.findVersions({ collection: 'partners', where: { parent: { equals: p.id } } })).totalDocs).toBe(2)
  const link = await op(payload, 'create', 'short-links', { slug: `v-${p.id}`, targetUrl: 'https://a.test.invalid' })
  expect((await payload.findVersions({ collection: 'short-links', where: { parent: { equals: link.id } } })).totalDocs).toBe(1)
})

describe('unique rules and checks', () => {
  it('campus names and course slugs repeat across partners, not within one', async () => {
    for (const slug of ['campuses', 'courses']) {
      const row = await makeRow(payload, slug)
      await op(payload, 'create', slug, { ...row, _status: 'published' })
      await expect(op(payload, 'create', slug, { ...row, _status: 'published' }), slug).rejects.toThrow()
      await publish(payload, slug) // same name and slug, another partner
    }
  })
  it('one offering per course, campus and intake', async () => {
    const row = await makeRow(payload, 'offerings')
    await op(payload, 'create', 'offerings', { ...row, _status: 'published' })
    await expect(op(payload, 'create', 'offerings', { ...row, _status: 'published' })).rejects.toThrow()
    await op(payload, 'create', 'offerings', { ...row, intakeYear: 2028, _status: 'published' })
  })
  it.each([{ intakeMonth: 13 }, { intakeMonth: 0 }, { intakeYear: 2025 }, { intakeYear: 2101 }, { feeNonEuCents: 12.5 }, { feeEuCents: -1 }])(
    'refuses an offering with %o',
    async (bad) => {
      const row = await makeRow(payload, 'offerings')
      await expect(op(payload, 'create', 'offerings', { ...row, ...bad, _status: 'published' })).rejects.toThrow(/invalid/i)
    },
  )
  it('a fee stays whole cents in the API, and a value no number can be read from is refused in a draft too', async () => {
    const o = await publish(payload, 'offerings')
    for (const feeNonEuCents of [{ typed: '12,50' }, ['12,50'], { value: 5 }])
      await expect(op(payload, 'update', 'offerings', { feeNonEuCents }, { id: o.id, draft: true }), JSON.stringify(feeNonEuCents)).rejects.toThrow(/invalid/i)
    expect((await op(payload, 'update', 'offerings', { feeEuCents: 1250050 }, { id: o.id })).feeEuCents).toBe(1250050)
    expect(await live('offerings', o.id)).toMatchObject({ fee_non_eu_cents: '1250000', fee_eu_cents: '1250050' })
  })
  it('the database itself refuses a wrong intake', async () => {
    for (const [col, value, name] of [['intake_month', 13, 'month'], ['intake_year', 2025, 'year']])
      await expect(payload.db.pool.query(`INSERT INTO offerings (${col}) VALUES (${value})`)).rejects.toThrow(`offerings_intake_${name}_check`)
  })
  it('a short link needs https even though it has no drafts', async () => {
    for (const targetUrl of ['http://a.test.invalid', 'javascript:alert(1)', undefined])
      await expect(op(payload, 'create', 'short-links', { slug: 'x', targetUrl }, { draft: true })).rejects.toThrow(/invalid/i)
  })
})

describe('delete', () => {
  const refuse = async (slug: string, id: string) => {
    await expect(op(payload, 'delete', slug, {}, as(admin(), { id })), slug).rejects.toThrow(/Archive or unpublish/)
    await expect(op(payload, 'delete', slug, {}, { id, overrideAccess: true }), slug).rejects.toThrow(/Archive or unpublish/)
    await payload.delete({ collection: slug as 'partners', where: { id: { equals: id } }, overrideAccess: true }).catch(() => undefined)
    expect(await live(slug, id), slug).toBeTruthy()
  }
  it('courses and offerings are never deleted, nor a campus with offerings', async () => {
    const o = await publish(payload, 'offerings')
    await refuse('offerings', o.id)
    await refuse('courses', o.course as string)
    await refuse('campuses', o.campus as string)
  })
  it('a partner is kept while anything points at it, drafts included', async () => {
    for (const slug of ['courses', 'campuses', 'scholarships']) {
      const row = await makeRow(payload, slug)
      await op(payload, 'create', slug, row, { draft: true })
      await refuse('partners', row.partner as string)
    }
    const p = await publish(payload, 'partners')
    await op(payload, 'create', 'short-links', { slug: `d-${p.id}`, targetUrl: 'https://a.test.invalid', partner: p.id })
    await refuse('partners', p.id)
  })
  it('Admin can delete a partner that was never on the site and nothing points at; an Editor cannot', async () => {
    const p = await op(payload, 'create', 'partners', await makeRow(payload, 'partners'), { draft: true })
    await expect(op(payload, 'delete', 'partners', {}, as(editor(), { id: p.id }))).rejects.toThrow(/not allowed/)
    await op(payload, 'delete', 'partners', {}, as(admin(), { id: p.id }))
    expect(await live('partners', p.id)).toBeUndefined()
  })
})

it('only Admin archives or brings back, also through an old version', async () => {
  const p = await publish(payload, 'partners')
  const when = '2026-12-10T12:00:00.000Z'
  expect((await op(payload, 'update', 'partners', { archivedAt: when }, as(editor(), { id: p.id }))).archivedAt ?? null).toBeNull()
  expect((await op(payload, 'update', 'partners', { archivedAt: when }, as(admin(), { id: p.id }))).archivedAt).toBe(when)
  expect((await op(payload, 'update', 'partners', { archivedAt: null, name: 'N' }, as(editor(), { id: p.id }))).archivedAt).toBe(when)

  const { docs } = await payload.findVersions({ collection: 'partners', where: { parent: { equals: p.id } }, sort: 'createdAt' })
  await payload.restoreVersion({ collection: 'partners', id: docs[0].id, ...as(editor()) } as Parameters<typeof payload.restoreVersion>[0])
  expect((await live('partners', p.id)).archived_at).not.toBeNull()

  expect((await op(payload, 'update', 'partners', { archivedAt: null }, as(admin(), { id: p.id }))).archivedAt ?? null).toBeNull()
})
