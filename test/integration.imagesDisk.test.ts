import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

// A laptop with nothing set up keeps working on its own disk, as before.
vi.hoisted(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith('MEDIA_S3_')) delete process.env[key]
  delete process.env.VERCEL
})
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

const { staffBrowser } = await import('./applications.helpers')
const { op } = await import('./facts.helpers')
const { asked } = await import('./fakeImages')
const { payloadInstance } = await import('./helpers')
const { added, ask, CACHE, notCached, onDisk, openUrl, png, replace, show, word } = await import('./images.helpers')

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

it('S4 disk: an upload is kept in the folder under a safe name, served, replaced and deleted', async () => {
  const [editor, admin] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'admin')]
  const [a, b, w] = [await png(), await png(), word()]
  const doc = await added(editor, { data: a, name: `${w} Átha লোগো.png` })
  expect(doc.filename).toMatch(/^[A-Za-z0-9._-]+-[0-9a-f]{8}\.png$/)
  expect(readFileSync(path.join(process.env.MEDIA_DIR!, doc.filename)).equals(a)).toBe(true)
  const partner = await show(payload, doc.id)
  const res = await openUrl(doc.url)
  expect([res.status, res.bytes.equals(a), res.headers.get('cache-control')]).toEqual([200, true, CACHE])
  const { json } = await replace(editor, doc.id, { data: b })
  expect((await openUrl(json.doc.url)).bytes.equals(b)).toBe(true)
  await op(payload, 'update', 'partners', { logo: null }, { id: partner.id }) // a picture in use is not deleted
  expect((await ask(admin, 'DELETE', `/media/${doc.id}`)).status).toBe(200)
  expect(onDisk()).toEqual([])
  const gone = await openUrl(json.doc.url)
  expect(gone.status).toBeGreaterThanOrEqual(400)
  notCached(gone)
  expect(asked()).toEqual([])
})

it('E6 disk: a bad range is 416, not kept by a cache', async () => {
  const doc = await added(await staffBrowser(payload, 'editor'), { data: await png() })
  await show(payload, doc.id)
  expect((await openUrl(doc.url, { range: 'bytes=0-3' })).status).toBe(206)
  const res = await openUrl(doc.url, { range: 'bytes=999999-' })
  expect(res.status).toBe(416)
  notCached(res)
})
