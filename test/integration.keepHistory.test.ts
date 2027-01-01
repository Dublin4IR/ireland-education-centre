import { createLocalReq, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { admin, editor, makeRow, op, publish, uid } from './facts.helpers'
import { payloadInstance, withEmptySettings } from './helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// D-110: what was on the site keeps its history (src/facts/refuseDelete.ts).
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const versions = async (slug: string, parent: string, where: Where = {}) =>
  (await payload.countVersions({ collection: slug as 'pages', where: { and: [{ parent: { equals: parent } }, where] } })).totalDocs
const published = (slug: string, parent: string) => versions(slug, parent, { 'version._status': { equals: 'published' } })
const KEPT = 'This was on the site, so its history is kept. Unpublish it instead.'
const USED = 'An Essentials entry that was on the site used this link, so it is kept.'
const remove = (slug: string, id: string, user = admin()) => op(payload, 'delete', slug, {}, { id, user, overrideAccess: false })
const shortLink = () => op(payload, 'create', 'short-links', { slug: `k-${uid()}`, targetUrl: 'https://u.test.invalid/x', kind: 'essentials' })
// Whoever asks for the row waits until `act` is done.
const during = async <T>(act: (req: Awaited<ReturnType<typeof createLocalReq>>) => Promise<unknown>, other: () => Promise<T>) => {
  const req = await createLocalReq({}, payload)
  req.transactionID = (await payload.db.beginTransaction())!
  await act(req)
  const waiting = other()
  waiting.catch(() => {})
  await vi.waitFor(async () => expect(await q(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND cardinality(pg_blocking_pids(pid)) > 0`)).not.toEqual([]), 5_000)
  await payload.db.commitTransaction(req.transactionID)
  return waiting
}

describe('what was on the site cannot be deleted', () => {
  it.each(['partners', 'campuses', 'scholarships', 'cost-figures', 'essentials', 'guide-pages', 'visa-steps', 'pages'])('%s: refused for an Admin and for our own code, also once it is unpublished', async (slug) => {
    const { id } = await publish(payload, slug)
    await expect(remove(slug, id)).rejects.toThrow(KEPT)
    await expect(remove(slug, id, editor())).rejects.toThrow(/not allowed/)
    await op(payload, 'update', slug, { _status: 'draft' }, { id })
    await expect(remove(slug, id)).rejects.toThrow(KEPT)
    await expect(op(payload, 'delete', slug, {}, { id })).rejects.toThrow(KEPT)
    expect(await published(slug, id)).toBe(1)
  })

  it('one request on many rows takes only what was never on the site', async () => {
    const kept = await Promise.all([1, 2, 3].map(() => publish(payload, 'guide-pages')))
    const draft = await op(payload, 'create', 'guide-pages', await makeRow(payload, 'guide-pages'), { draft: true })
    const answer = (await op(payload, 'delete', 'guide-pages', {}, { where: { id: { in: [...kept, draft].map((r) => r.id) } }, user: admin(), overrideAccess: false })) as unknown as { docs: { id: string }[]; errors: { message: string }[] }
    expect(answer.docs.map((d) => d.id)).toEqual([draft.id])
    expect(answer.errors.map((e) => e.message)).toEqual([KEPT, KEPT, KEPT])
    expect(await Promise.all(kept.map((r) => published('guide-pages', r.id)))).toEqual([1, 1, 1])
    expect(await versions('guide-pages', draft.id)).toBe(0)
  })

  it('a delete that arrives while a publish is being saved waits for it, and is refused', async () => {
    const { id } = await op(payload, 'create', 'guide-pages', await makeRow(payload, 'guide-pages'), { draft: true })
    const publishing = (req: object) => op(payload, 'update', 'guide-pages', { _status: 'published' }, { id, req } as never)
    await expect(during(publishing, () => remove('guide-pages', id))).rejects.toThrow(KEPT)
    expect(await published('guide-pages', id)).toBe(1)
  })
})

describe('no version is thrown away', () => {
  it.each(['guide-pages', 'courses', 'cost-figures'])('%s: the published one is still there after 100 more saves', async (slug) => {
    const { id } = await publish(payload, slug)
    await op(payload, 'update', slug, { _status: 'draft' }, { id })
    for (let i = 0; i < 100; i++) await op(payload, 'update', slug, { sourceUrl: `https://source.test.invalid/${i}` }, { id, draft: true })
    expect([await versions(slug, id), await published(slug, id)]).toEqual([102, 1])
    await expect(remove(slug, id)).rejects.toThrow(slug === 'courses' ? /never deleted/ : KEPT)
  }, 60_000)
})

describe('a short link that an Essentials entry uses', () => {
  const linkOf = async (id: string) => (await q('SELECT short_link_id AS link FROM essentials WHERE id = $1', [id]))[0].link

  it('stays while an entry on the site uses it, and after the entry got another one', async () => {
    const [a, b] = [await shortLink(), await shortLink()]
    const { id } = await publish(payload, 'essentials', { shortLink: a.id })
    await expect(remove('short-links', a.id)).rejects.toThrow(USED)
    await op(payload, 'update', 'essentials', { shortLink: b.id, _status: 'published' }, { id })
    await expect(remove('short-links', a.id)).rejects.toThrow(USED)
    await expect(remove('short-links', a.id, editor())).rejects.toThrow(/not allowed/)
    await op(payload, 'delete', 'short-links', {}, { where: { id: { in: [a.id, b.id] } }, user: admin(), overrideAccess: false })
    expect(await linkOf(id)).toBe(b.id)
    expect((await q('SELECT version_short_link_id AS link FROM _essentials_v WHERE parent_id = $1 ORDER BY created_at, id', [id])).map((v) => v.link)).toEqual([a.id, b.id])
  })

  it('stays while a draft uses it, and can go with it', async () => {
    const a = await shortLink()
    const { id } = await op(payload, 'create', 'essentials', { ...(await makeRow(payload, 'essentials')), shortLink: a.id }, { draft: true })
    await expect(remove('short-links', a.id)).rejects.toThrow('Still used by essentials. Take it out there first, also in drafts.')
    expect(await linkOf(id)).toBe(a.id)
    await remove('essentials', id)
    await remove('short-links', a.id)
    expect(await q('SELECT 1 FROM short_links WHERE id = $1', [a.id])).toEqual([])
  })

  it('stays when an entry with it is being published at this moment', async () => {
    const a = await shortLink()
    const row = { ...(await makeRow(payload, 'essentials')), shortLink: a.id, _status: 'published' }
    await expect(during((req) => op(payload, 'create', 'essentials', row, { req } as never), () => remove('short-links', a.id))).rejects.toThrow(USED)
  })
})

it('the number of an unpublished step is taken, and the answer says what to do', async () => {
  const { id, stepOrder } = (await publish(payload, 'visa-steps')) as unknown as { id: string; stepOrder: number }
  await op(payload, 'update', 'visa-steps', { _status: 'draft' }, { id })
  const again = op(payload, 'create', 'visa-steps', { ...(await makeRow(payload, 'visa-steps')), stepOrder })
  await expect(again).rejects.toMatchObject({ data: { errors: [{ path: 'stepOrder', message: 'Already in use, maybe by an entry that is not on the site. Choose another, or change that entry instead of making a new one.' }] } })
})

it("Payload's own option to unpublish writes over no version of the site settings", async () => {
  await withEmptySettings(payload, async (req) => {
    const save = (companyName: string, more = {}) => payload.updateGlobal({ slug: 'site-settings', data: { companyName }, req, ...more })
    await save('First')
    await save('Second', { unpublishAllLocales: true })
    const { docs } = await payload.findGlobalVersions({ slug: 'site-settings', sort: 'createdAt', req })
    expect(docs.map((d) => d.version.companyName)).toEqual(['First', 'Second'])
  })
})
