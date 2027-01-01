import { createLocalReq, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { account, admin, editor, FACTS, makeRow, op, publish, uid } from './facts.helpers'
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

  it('a refused scholarship stays on the lists of the students who saved it, also when others go in the same request', async () => {
    const kept = await publish(payload, 'scholarships')
    const draft = await op(payload, 'create', 'scholarships', await makeRow(payload, 'scholarships'), { draft: true })
    const ids = [kept.id, draft.id]
    await q('INSERT INTO saved_items (scholarship_id) SELECT unnest($1::uuid[])', [ids])
    await op(payload, 'delete', 'scholarships', {}, { where: { id: { in: ids } }, user: admin(), overrideAccess: false })
    expect(await q('SELECT scholarship_id AS id FROM saved_items WHERE scholarship_id = ANY($1)', [ids])).toEqual([{ id: kept.id }])
    await q('DELETE FROM saved_items WHERE scholarship_id = $1', [kept.id])
  })

  it('a delete that arrives while a publish is being saved waits for it, and is refused', async () => {
    const { id } = await op(payload, 'create', 'guide-pages', await makeRow(payload, 'guide-pages'), { draft: true })
    const publishing = (req: object) => op(payload, 'update', 'guide-pages', { _status: 'published' }, { id, req } as never)
    await expect(during(publishing, () => remove('guide-pages', id))).rejects.toThrow(KEPT)
    expect(await published('guide-pages', id)).toBe(1)
  })
})

// Since nothing that was on the site can be deleted, this is how it leaves the site. The request is the one of our button (OpenedVersion.tsx).
describe('an entry can always be taken off the site', () => {
  const off = (slug: string, id: string, data = {}, more = {}) => op(payload, 'update', slug, { _status: 'draft', ...data }, { id, user: editor(), overrideAccess: false, ...more })
  const onSite = async (slug: string, id: string) => (await payload.find({ collection: slug as 'pages', where: { id: { equals: id } }, overrideAccess: false })).totalDocs === 1
  const history = async (slug: string, id: string, field: string) =>
    (await payload.findVersions({ collection: slug as 'pages', where: { parent: { equals: id } }, sort: 'createdAt', depth: 0 })).docs.map(({ latest, version }) => [version._status, (version as never)[field] ?? null, latest])

  it.each([...FACTS, 'pages'])('%s: also while an unfinished draft waits, and every version stays', async (slug) => {
    const needed = slug === 'pages' ? 'title' : 'sourceUrl'
    const row = await publish(payload, slug)
    await op(payload, 'update', slug, { [needed]: null }, { id: row.id, draft: true })
    await off(slug, row.id)
    expect(await history(slug, row.id, needed)).toEqual([['published', row[needed], false], ['draft', null, false], ['draft', null, true]])
    expect(await onSite(slug, row.id)).toBe(false)
  })

  it('also when a newer rule refuses what is on the site', async () => {
    const { id } = await publish(payload, 'guide-pages')
    await q('UPDATE guide_pages SET source_url = NULL WHERE id = $1', [id])
    await q('UPDATE _guide_pages_v SET version_source_url = NULL WHERE parent_id = $1', [id])
    await off('guide-pages', id)
    expect(await history('guide-pages', id, 'sourceUrl')).toEqual([['published', null, false], ['draft', null, true]])
  })

  // What the row itself could not hold: taken, or outside the rule of the database.
  it.each([
    ['guide-pages', 'an address in use', async () => ({ slug: (await publish(payload, 'guide-pages')).slug })],
    ['partners', 'an address in use', async () => ({ slug: (await publish(payload, 'partners')).slug })],
    ['visa-steps', 'a number in use', async () => ({ stepOrder: (await publish(payload, 'visa-steps')).stepOrder })],
    ['offerings', 'month 13', async () => ({ intakeMonth: 13 })],
  ])('%s: also when the draft has %s', async (slug, _, wrong) => {
    const { id } = await publish(payload, slug)
    await op(payload, 'update', slug, await wrong(), { id, draft: true })
    await off(slug, id)
    expect(await onSite(slug, id)).toBe(false)
  })

  it.each([
    ['offerings', 'month', { intakeMonth: 10 }],
    ['campuses', 'name', { name: 'North' }],
    ['courses', 'address', { slug: 'north' }],
  ])('%s: also when a colleague published another one with the %s of the draft', async (slug, _, change) => {
    const { id, ...row } = await publish(payload, slug)
    await op(payload, 'update', slug, change, { id, draft: true })
    await op(payload, 'create', slug, { ...row, ...change })
    await expect(op(payload, 'update', slug, { sourceUrl: 'https://source.test.invalid/other' }, { id, draft: true })).rejects.toThrow(/already/)
    await off(slug, id)
    expect(await onSite(slug, id)).toBe(false)
  })

  it('the next save in the same request is checked again', async () => {
    const { id, ...same } = await publish(payload, 'offerings')
    const req = await createLocalReq({}, payload)
    await op(payload, 'update', 'offerings', { _status: 'draft' }, { id, req } as never)
    await expect(op(payload, 'create', 'offerings', same, { req } as never)).rejects.toThrow('This intake exists already. Open that one')
  })

  // RUNBOOK.md: a list starts from what was on the site (as Payload does), so the draft is no longer the newest. It is not lost.
  it('"Unpublish" in a list takes it off too, and the unfinished draft is then under Versions', async () => {
    const { id } = await publish(payload, 'guide-pages', { title: 'Old' })
    await op(payload, 'update', 'guide-pages', { title: 'Unfinished', sourceUrl: null }, { id, draft: true })
    await op(payload, 'update', 'guide-pages', { _status: 'draft' }, { where: { id: { in: [id] } }, user: editor(), overrideAccess: false })
    expect(await onSite('guide-pages', id)).toBe(false)
    expect(await history('guide-pages', id, 'title')).toEqual([['published', 'Old', false], ['draft', 'Unfinished', false], ['draft', 'Old', true]])
  })

  // RUNBOOK.md, "To use its web address or step number again".
  it('its address is free once it was published with another one and taken off, not by "Save Draft"', async () => {
    const { id, slug } = await publish(payload, 'guide-pages')
    await op(payload, 'update', 'guide-pages', { slug: `old-${uid()}` }, { id, draft: true })
    await off('guide-pages', id)
    await expect(publish(payload, 'guide-pages', { slug })).rejects.toThrow(/slug/)
    await op(payload, 'update', 'guide-pages', { _status: 'published' }, { id })
    await off('guide-pages', id)
    await expect(publish(payload, 'guide-pages', { slug })).resolves.toMatchObject({ slug })
  })

  // RUNBOOK.md, "To erase something for good".
  it('a name that must go by law can be erased by hand, and then the entry too', async () => {
    const { id } = await publish(payload, 'guide-pages', { title: 'Mary Example' })
    await op(payload, 'update', 'guide-pages', { title: 'A student', _status: 'published' }, { id })
    await off('guide-pages', id)
    await q('DELETE FROM _guide_pages_v WHERE parent_id = $1 AND latest IS NOT TRUE', [id])
    expect(await history('guide-pages', id, 'title')).toEqual([['draft', 'A student', true]])
    expect(await q(`SELECT 1 FROM guide_pages g WHERE g::text LIKE '%Mary Example%' UNION ALL SELECT 1 FROM _guide_pages_v v WHERE v::text LIKE '%Mary Example%'`)).toEqual([])
    await remove('guide-pages', id)
    expect(await q('SELECT 1 FROM guide_pages WHERE id = $1', [id])).toEqual([])
  })

  it('nothing else gets past the checks: other fields in the same save, an account, a save as draft', async () => {
    const { id, title } = await publish(payload, 'guide-pages')
    await expect(off('guide-pages', id, { title: '' })).rejects.toThrow(/Title/)
    for (const user of [account('student'), account('company'), null]) await expect(off('guide-pages', id, {}, { user })).rejects.toThrow(/not allowed/)
    await expect(off('guide-pages', uid())).rejects.toThrow(/Not Found/)
    expect(await history('guide-pages', id, 'title')).toEqual([['published', title, true]])
    await off('guide-pages', id, {}, { draft: true })
    expect(await onSite('guide-pages', id)).toBe(true)
    await op(payload, 'update', 'guide-pages', { title: '' }, { id, draft: true })
    await expect(off('guide-pages', id, { sourceUrl: 'https://source.test.invalid/other' })).rejects.toThrow(/Title/)
    expect(await onSite('guide-pages', id)).toBe(true)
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
    await expect(remove('short-links', a.id)).rejects.toThrow(/^Still used by essentials \(.+\), so k-.+ was not deleted\. Take it out there first, also in drafts\.$/)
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

describe('C7 and B18 "Restore this version"', () => {
  it('goes over a newer draft, which stays under Versions', async () => {
    const { id } = await publish(payload, 'guide-pages', { title: 'First' })
    const [old] = await q('SELECT id FROM _guide_pages_v WHERE parent_id = $1', [id])
    await op(payload, 'update', 'guide-pages', { title: 'Draft of a colleague' }, { id, draft: true })
    await payload.restoreVersion({ collection: 'guide-pages', id: old.id, user: editor() as never, overrideAccess: false })
    const titles = (await q('SELECT version_title AS title, latest FROM _guide_pages_v WHERE parent_id = $1 ORDER BY latest DESC NULLS LAST, title', [id])).map((v) => [v.title, !!v.latest])
    expect(titles).toEqual([['First', true], ['Draft of a colleague', false], ['First', false]])
  })

  it('the window says so before, and a refusal says what to do', async () => {
    const { t } = await createLocalReq({}, payload)
    expect(t('version:aboutToRestore', { label: 'Guide Pages', versionDate: '1 May' })).toMatch(/Guide Pages.*on 1 May.*newer draft of a colleague.*stays under Versions/)
    expect(t('version:problemRestoringVersion')).toMatch(/was not restored.*Copy what you need/)
  })
})
