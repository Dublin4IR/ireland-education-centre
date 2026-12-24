import { rmSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { op } from './facts.helpers'
import { payloadInstance } from './helpers'
import { added, png, show, word } from './images.helpers'
import { document, PartnerPage, PartnersPage, withSettings } from './public.helpers'
import { call } from './route.helpers'

// Like Next's unstable_cache for what matters here (see integration.cache.public.test.ts).
const store = vi.hoisted(() => new Map<string, unknown>())
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>, keys: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keys, args])
      if (!store.has(key)) store.set(key, await fn(...args))
      return store.get(key)
    },
  revalidateTag: vi.fn(),
}))
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// B7 of fix round 1: the kept partner pages follow every condition that decides whether a logo is public.
const ON = '2026-01-05T12:00:00.000Z'
let payload: Payload
let restore: () => Promise<void>
let editor: Awaited<ReturnType<typeof staffBrowser>>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  restore = await withSettings(payload)
  editor = await staffBrowser(payload, 'editor')
})
afterAll(async () => {
  await restore()
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

const setup = async () => {
  const [alt, name] = [`alt-${word()}`, `Uni ${word()}`]
  const logo = await added(editor, { data: await png() }, { alt })
  const p = await show(payload, logo.id, { name })
  // The address of the logo on each page that shows the partner; `gone` is a page without the partner, null one without its logo.
  const pages = async () => {
    const [list, one] = [await document(PartnersPage), await document(PartnerPage, { params: { slug: p.slug }, searchParams: {} }).catch(() => '')]
    return [list, one].map((html) => {
      if (!html.includes(name)) return 'gone'
      const tag = [...html.matchAll(/<img[^>]*>/g)].map((m) => m[0]).find((t) => t.includes(alt))
      return tag?.match(/src="([^"]*)"/)?.[1] ?? null
    })
  }
  const opens = async () => (await call(null, 'GET', `/media/file/${logo.filename}`)).status
  const update = (data: object, draft = false) => op(payload, 'update', 'partners', { ...data }, { id: p.id, draft })
  const query = (text: string) => payload.db.pool.query(text, [p.id])
  return { logo, p, alt, pages, opens, update, query, shown: [`/api/media/file/${logo.filename}`, `/api/media/file/${logo.filename}`] }
}
type Setup = Awaited<ReturnType<typeof setup>>

it.each<[string, (s: Setup) => Promise<unknown>, (s: Setup) => Promise<unknown>, null | 'gone']>([
  ['the permission is taken back', (s) => s.update({ logoPermissionOn: null, _status: 'published' }), (s) => s.update({ logoPermissionOn: ON, _status: 'published' }), null],
  ['the permission is taken back by hand in the database', (s) => s.query('UPDATE partners SET logo_permission_on = NULL WHERE id = $1'), (s) => s.query('UPDATE partners SET logo_permission_on = now() WHERE id = $1'), null],
  ['the logo is taken off', (s) => s.update({ logo: null, _status: 'published' }), (s) => s.update({ logo: s.logo.id, _status: 'published' }), null],
  ['the partner is unpublished', (s) => s.update({ _status: 'draft' }), (s) => s.update({ _status: 'published' }), 'gone'],
  ['the partner is archived', (s) => s.update({ archivedAt: ON, _status: 'published' }), (s) => s.update({ archivedAt: null, _status: 'published' }), 'gone'],
])('B7 %s: the pages and the file follow at once, and back again', async (_, away, back, without) => {
  const s = await setup()
  for (let round = 0; round < 2; round++) {
    expect(await s.pages(), 'as before').toEqual(s.shown)
    expect(await s.opens()).toBe(200)
    await away(s)
    expect(await s.pages(), 'no broken picture').toEqual([without, without])
    expect(await s.opens()).toBe(404)
    await back(s)
  }
  expect(await s.pages()).toEqual(s.shown)
})

it('B7 a newer draft with another logo changes nothing until it is published, and then the new one is shown', async () => {
  const s = await setup()
  const next = await added(editor, { data: await png() }, { alt: s.alt })
  await s.update({ logo: next.id }, true)
  expect(await s.pages()).toEqual(s.shown)
  await s.update({ logo: next.id, _status: 'published' })
  expect(await s.pages()).toEqual([next.url, next.url])
  expect(await s.opens(), 'the old logo belongs to nobody now').toBe(404)
})

it('B7 a new file for the same image is shown under its own address', async () => {
  const s = await setup()
  await s.pages() // kept
  const f = new FormData()
  f.append('file', new File([new Uint8Array(await png())], `${word()}.png`, { type: 'image/png' }))
  f.append('_payload', '{}')
  const { json } = await call(editor, 'PATCH', `/media/${s.logo.id}`, f)
  expect(json.doc.url).not.toBe(s.logo.url)
  expect(await s.pages()).toEqual([json.doc.url, json.doc.url])
})
