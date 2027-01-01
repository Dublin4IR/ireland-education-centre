import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { applicant, staffBrowser } from './applications.helpers'
import { admin, type Doc, editor, op, publish } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Only an Admin takes a partner or a course off the site or brings it back. Another person's save never changes `archivedAt`, whatever
// the request, an older draft or an older version says: a draft carries on what an Admin left waiting in a draft, and what would write
// the row itself is refused while something waits.
let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
let ed: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  boss = await staffBrowser(payload, 'admin')
  ed = await staffBrowser(payload, 'editor')
})
afterAll(() => payload.destroy())

const WHEN = '2026-12-10T12:00:00.000Z'
const as = (user: unknown, rest = {}) => ({ user, overrideAccess: false, ...rest })
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const iso = (at: Date | null) => at && at.toISOString()
const live = async (slug: string, id: string) => iso((await q(`SELECT archived_at FROM ${slug} WHERE id = $1`, [id]))[0].archived_at)
// The newest first: `latest`, because a restored version keeps the creation date of the row.
const versions = async (slug: string, id: string) => (await q(`SELECT version_archived_at AS at FROM _${slug}_v WHERE parent_id = $1 ORDER BY latest DESC NULLS LAST, created_at DESC, id`, [id])).map((r) => iso(r.at))
const seen = async (slug: string, id: string) => (await new Browser().send('GET', `/${slug}/${id}`)).status

describe.each([
  ['partners', 'name', 'Partner'],
  ['courses', 'title', 'Course'],
] as const)('%s', (slug, title, type) => {
  let id: string
  beforeEach(async () => {
    id = (await publish(payload, slug)).id
  })
  const archive = async () => expect((await boss.send('PATCH', `/${slug}/${id}`, { archivedAt: WHEN, _status: 'published' })).status).toBe(200)
  const oldest = async () => (await ed.send('GET', `/${slug}/versions?where[parent][equals]=${id}&sort=createdAt`)).body.docs[0].id as string

  it.each(['form', 'form without archivedAt', 'status only'])('an Editor restores an old version as a draft, then publishes it (%s): it stays archived', async (how) => {
    await archive()
    expect((await ed.send('POST', `/${slug}/versions/${await oldest()}?draft=true`)).status).toBe(200)
    expect(await versions(slug, id)).toEqual([WHEN, WHEN, null])
    const form = (await ed.send('GET', `/${slug}/${id}?draft=true&depth=0`)).body
    const body = how === 'status only' ? { _status: 'published' } : { ...form, archivedAt: how === 'form' ? null : undefined, _status: 'published' }
    expect((await ed.send('PATCH', `/${slug}/${id}?depth=0`, body)).status).toBe(200)
    expect(await live(slug, id)).toBe(WHEN)
    expect((await versions(slug, id))[0]).toBe(WHEN)
    expect(await seen(slug, id)).toBe(404)
  })

  // Every way in, each with a newest version that disagrees with the live row, as a draft of an Admin leaves it.
  const publishing: [string, () => Promise<unknown>][] = [
    ['edit', () => ed.send('PATCH', `/${slug}/${id}`, { [title]: 'x' })],
    ['publish', () => ed.send('PATCH', `/${slug}/${id}`, { _status: 'published' })],
    ['publish, answer without the field', () => ed.send('PATCH', `/${slug}/${id}?select[${title}]=true`, { _status: 'published' })],
    ['publish as if it were a draft', () => ed.send('PATCH', `/${slug}/${id}?draft=true`, { _status: 'published' })],
    ['unpublish together with another change', () => ed.send('PATCH', `/${slug}/${id}`, { [title]: 'x', _status: 'draft' })],
    ['a draft of a word Payload does not know', () => ed.send('PATCH', `/${slug}/${id}?draft=yes`, { [title]: 'x', _status: 'draft' })],
    ['restore', async () => ed.send('POST', `/${slug}/versions/${await oldest()}`)],
    ['many at once', () => ed.send('PATCH', `/${slug}?where[id][in]=${id}`, { [title]: 'x', archivedAt: null })],
    ['GraphQL', () => ed.graphql(`mutation { update${type}(id: "${id}", data: { ${title}: "x", archivedAt: null }) { id } }`)],
    ['GraphQL restore', async () => ed.graphql(`mutation { restoreVersion${type}(id: "${await oldest()}") { id } }`)],
  ]
  const drafting: [string, () => Promise<unknown>][] = [
    ['draft', () => ed.send('PATCH', `/${slug}/${id}?draft=true`, { [title]: 'x', archivedAt: '2026-01-01T12:00:00.000Z' })],
    ['autosave', () => ed.send('PATCH', `/${slug}/${id}?draft=true&autosave=true`, { [title]: 'x', archivedAt: null })],
    ['many drafts at once', () => ed.send('PATCH', `/${slug}?draft=true&where[id][in]=${id}`, { [title]: 'x', archivedAt: null })],
    ['restore as a draft', async () => ed.send('POST', `/${slug}/versions/${await oldest()}?draft=true`)],
    ['unpublish', () => ed.send('PATCH', `/${slug}/${id}`, { _status: 'draft' })],
    ['GraphQL', () => ed.graphql(`mutation { update${type}(id: "${id}", draft: true, data: { ${title}: "x", archivedAt: null }) { id } }`)],
  ]
  const WAITS: [string, string | null, string | null][] = [['bring it back', WHEN, null], ['take it off the site', null, WHEN]]
  describe.each(WAITS)('while an Admin has a draft that would %s', (_, now, waits) => {
    beforeEach(async () => {
      if (now) await archive()
      await boss.send('PATCH', `/${slug}/${id}?draft=true`, { archivedAt: waits })
      expect([await live(slug, id), (await versions(slug, id))[0]]).toEqual([now, waits])
    })
    it.each(publishing)('an Editor cannot do it, and the date still waits: %s', async (_, save) => {
      const before = await versions(slug, id)
      expect(JSON.stringify(await save())).toContain('An Admin changed the archive date in a draft here')
      expect([await live(slug, id), await versions(slug, id)]).toEqual([now, before])
      await boss.send('PATCH', `/${slug}/${id}`, { _status: 'published' })
      expect(await live(slug, id)).toBe(waits)
    })
    it.each(drafting)("an Editor's own draft is saved and carries the date on: %s", async (_, save) => {
      const before = await versions(slug, id)
      const res = await save()
      const after = await versions(slug, id)
      expect(after.length, JSON.stringify(res)).toBe(before.length + 1)
      expect([await live(slug, id), after[0]]).toEqual([now, waits])
      await boss.send('PATCH', `/${slug}/${id}`, { _status: 'published' })
      expect(await live(slug, id)).toBe(waits)
    })
  })

  it.each([...publishing, ...drafting])('with nothing waiting, an Editor works as before: %s', async (_, save) => {
    await archive()
    const before = await versions(slug, id)
    const res = await save()
    const after = await versions(slug, id)
    expect(after.length, JSON.stringify(res)).toBe(before.length + 1)
    expect([await live(slug, id), after[0]]).toEqual([WHEN, WHEN])
  })

  it('every other role, a student and an Admin without the code change nothing at all', async () => {
    await archive()
    const before = await versions(slug, id)
    const halfway = await staffBrowser(payload, 'admin')
    halfway.jar.clear()
    await halfway.login(halfway.email)
    const student = await applicant(payload)
    const others: [string, (method: string, path: string, body?: unknown) => Promise<{ status: number }>][] = [
      ['visitor', (m, p, b) => new Browser().send(m, p, b)],
      ['Admin without the code', (m, p, b) => halfway.send(m, p, b)],
      ['student', async (m, p, b) => {
        const browser = new Browser()
        const [name, value] = student.cookie!.split(';')[0].split('=')
        browser.jar.set(name, value)
        return browser.send(m, p, b)
      }],
    ]
    for (const role of ['adviser', 'sales', 'builder', 'teacher', 'fineanswer'] as const) {
      const browser = await staffBrowser(payload, role)
      others.push([role, (m, p, b) => browser.send(m, p, b)])
    }
    const version = await oldest()
    for (const [who, send] of others) {
      expect((await send('PATCH', `/${slug}/${id}`, { archivedAt: null })).status, who).toBe(403)
      expect((await send('PATCH', `/${slug}?where[id][equals]=${id}`, { archivedAt: null })).status, who).toBe(403)
      expect((await send('POST', `/${slug}/versions/${version}`)).status, who).toBe(403)
    }
    expect(await live(slug, id)).toBe(WHEN)
    expect(await versions(slug, id)).toEqual(before)
  })

  it('an Admin works as before: archives through a draft, brings back by hand or by an old version', async () => {
    await boss.send('PATCH', `/${slug}/${id}?draft=true`, { archivedAt: WHEN })
    expect([await live(slug, id), (await versions(slug, id))[0]]).toEqual([null, WHEN])
    await boss.send('PATCH', `/${slug}/${id}`, { _status: 'published' })
    expect(await live(slug, id)).toBe(WHEN)
    await boss.send('PATCH', `/${slug}/${id}`, { archivedAt: null })
    expect([await live(slug, id), await seen(slug, id)]).toEqual([null, 200])
    await archive()
    expect((await boss.send('POST', `/${slug}/versions/${await oldest()}`)).status).toBe(200)
    expect([await live(slug, id), await seen(slug, id)]).toEqual([null, 200])
  })

  it('our own code without a user works as before', async () => {
    await op(payload, 'update', slug, { archivedAt: WHEN }, { id })
    expect(await live(slug, id)).toBe(WHEN)
    await op(payload, 'update', slug, { archivedAt: null }, { id })
    expect(await live(slug, id)).toBeNull()
  })

  // Holds the saves of one role between Payload's read and its write.
  const heldSave = async (role: string, save: () => Promise<Doc>, meanwhile: () => Promise<unknown>) => {
    let go = () => {}
    let arrived = () => {}
    const [gate, there] = [new Promise<void>((r) => { go = r }), new Promise<void>((r) => { arrived = r })]
    const hooks = payload.collections[slug].config.hooks.beforeValidate
    const wait = async ({ req }: { req: { user?: { role?: string } | null } }) => {
      if (req.user?.role !== role) return
      arrived()
      await gate
    }
    hooks.push(wait as never)
    try {
      const saving = save()
      await there
      await meanwhile()
      go()
      await saving
    } finally {
      go()
      hooks.splice(hooks.indexOf(wait as never), 1)
    }
  }
  it.each([['publish', false], ['draft', true]])("an Editor's %s that began before the Admin archived does not undo it", async (_, draft) => {
    await heldSave(
      'editor',
      () => op(payload, 'update', slug, draft ? { [title]: 'x' } : { _status: 'published' }, as(editor(), { id, draft })),
      () => op(payload, 'update', slug, { archivedAt: WHEN }, as(admin(), { id })),
    )
    expect([await live(slug, id), (await versions(slug, id))[0]]).toEqual([WHEN, WHEN])
    expect(await seen(slug, id)).toBe(404)
  })

  it("an Editor's save waits for an archive that is not committed yet, and takes its value", async () => {
    const c = await payload.db.pool.connect()
    try {
      await c.query('BEGIN')
      await c.query(`UPDATE ${slug} SET archived_at = $2 WHERE id = $1`, [id, WHEN])
      await c.query(`UPDATE _${slug}_v SET version_archived_at = $2 WHERE parent_id = $1`, [id, WHEN])
      const saving = op(payload, 'update', slug, { [title]: 'x' }, as(editor(), { id, draft: true }))
      const waiting = async () => (await q(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query LIKE '%archived_at%' AND datname = current_database()`)).length
      await vi.waitFor(async () => expect(await waiting()).toBe(1), 5000)
      await c.query('COMMIT')
      await saving
    } finally {
      await c.query('ROLLBACK')
      c.release()
    }
    expect((await versions(slug, id))[0]).toBe(WHEN)
  })

  it('a crowd of saves, many rows at once among them, all end, and the archive stands', async () => {
    const other = (await publish(payload, slug)).id
    const both = { id: { in: [id, other] } }
    await Promise.all([
      op(payload, 'update', slug, { archivedAt: WHEN }, as(admin(), { id })),
      ...[id, other, id, other].map((row, i) => op(payload, 'update', slug, { [title]: `x${i}` }, as(editor(), { id: row, draft: i % 2 === 0 }))),
      op(payload, 'update', slug, { [title]: 'many' }, as(editor(), { where: both, draft: true })),
      op(payload, 'update', slug, { [title]: 'many' }, as(editor(), { where: both })),
    ])
    expect([await live(slug, id), await live(slug, other)]).toEqual([WHEN, null])
  }, 20_000)
})
