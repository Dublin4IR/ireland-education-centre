import { existsSync, readdirSync } from 'node:fs'
import type { Payload } from 'payload'
import sharp from 'sharp'
import { expect, vi } from 'vitest'
import * as route from '../src/app/(payload)/api/[...slug]/route'
import { BUCKET, imageHost, imageRequests, images, KEY_ID, SECRET_KEY } from './fakeImages'
import { publish } from './facts.helpers'
import { Browser } from './http'
import { checkAnswer } from './openapi'

// Uploads and reads images as the admin panel and a visitor do, through the route file of /api. A file using this fakes
// next/headers (test/http.ts).
export const CACHE = 'public, max-age=3600, s-maxage=86400'

// Every picture has a colour of its own, so no two have the same bytes.
let n = 0
const picture = () => {
  const [r, g, b] = [n & 255, (n >> 8) & 255, Math.floor(Math.random() * 256)]
  n++
  return sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g, b } } })
}
export const png = () => picture().png().toBuffer()
export const jpeg = () => picture().jpeg().toBuffer()
export const webp = () => picture().webp({ lossless: true }).toBuffer()
// A real PNG with zeros after its end, which every reader ignores, to reach an exact size.
export const pngOf = async (size: number) => {
  const start = await png()
  return Buffer.concat([start, Buffer.alloc(size - start.length)])
}

// Without a name each upload gets its own: a name already taken would hide what a test looks for behind a refusal.
export type Upload = { data: Buffer; name?: string; type?: string }
export const word = () => `t${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`

// What Next gives the handler beside the request: the parts of the address, decoded.
export const slugOf = ({ url }: Request) => ({ params: Promise.resolve({ slug: new URL(url).pathname.replace('/api/', '').split('/').map(decodeURIComponent) }) })
// Any request, through the handlers Next itself calls. `body` as given; the answer whole.
export const ask = async (who: Browser | null, method: string, path: string, body?: BodyInit, more: Record<string, string> = {}, origin = 'http://localhost:3000') => {
  const browser = who ?? new Browser() // a visitor
  const request = new Request(`${origin}/api${path}`, { method, headers: browser.headers(more), body })
  const res = await browser.visit(() => route[method as 'GET'](request, slugOf(request)))
  const bytes = Buffer.from(await res.arrayBuffer())
  const isJson = res.headers.get('content-type')?.startsWith('application/json')
  const json = isJson ? JSON.parse(bytes.toString()) : null
  if (json) checkAnswer(method, path, res.status, json)
  return { status: res.status, headers: res.headers, bytes, text: bytes.toString('latin1'), json }
}
export const askJson = (who: Browser | null, method: string, path: string, body: unknown) => ask(who, method, path, JSON.stringify(body), { 'content-type': 'application/json' })

// A form as the admin panel sends it: the fields as `_payload`, and the file.
export const form = (fields: object, file?: Upload) => {
  const f = new FormData()
  if (file) f.append('file', new File([new Uint8Array(file.data)], file.name ?? `${word()}.png`, { type: file.type ?? 'image/png' }))
  f.append('_payload', JSON.stringify(fields))
  return f
}
export const add = (who: Browser | null, file: Upload, fields: object = {}, query = '') => ask(who, 'POST', `/media${query}`, form({ alt: 'Logo', ...fields }, file))
export const replace = (who: Browser | null, id: string, file: Upload, fields: object = {}, query = '') => ask(who, 'PATCH', `/media/${id}${query}`, form(fields, file))

// An upload that must work, by its row.
export type Row = { id: string; alt: string; filename: string; url: string; mime_type: string; filesize: string; prefix: string | null; _objectkey: string | null; uploaded_by_id: string | null }
export const added = async (who: Browser, file: Upload, fields: object = {}) => {
  const { status, json, text } = await add(who, file, fields)
  if (status !== 201) throw new Error(`upload: ${status} ${text}`)
  return json.doc as { id: string; filename: string; url: string; mimeType: string; filesize: number }
}

// Puts an image on the public site: the logo of a published partner that gave permission. Without this only Admin and Editor see it.
export const show = (payload: Payload, image: string, extra: object = {}) => publish(payload, 'partners', { logo: image, logoPermissionOn: '2026-01-05T12:00:00.000Z', ...extra })

// The address as a browser reads it: a stray `#` or `?` in it would cut it short here too.
export const openUrl = (url: string, more: Record<string, string> = {}, who: Browser | null = null) => {
  const { pathname, search, origin } = new URL(url, 'http://localhost:3000')
  expect(origin, 'our own address').toBe('http://localhost:3000')
  expect(pathname).toMatch(/^\/api\/media\/file\//)
  return ask(who, 'GET', pathname.slice(4) + search, undefined, more)
}
export const open = (name: string, more: Record<string, string> = {}) => ask(null, 'GET', `/media/file/${name}`, undefined, more)
export const notCached = (res: { headers: Headers }, what = '') => expect(res.headers.get('cache-control') ?? '', what).not.toMatch(/public|max-age/)

export const db = (payload: Payload) => {
  const q = async <T = Row>(text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows as T[]
  return {
    q,
    row: async (id: string) => (await q('SELECT * FROM media WHERE id = $1', [id]))[0],
    byAlt: (alt: string) => q('SELECT * FROM media WHERE alt = $1 ORDER BY created_at', [alt]),
    all: () => q('SELECT * FROM media ORDER BY id'),
  }
}
// Changes to a stored image, asked for in the address.
export const EDITS = [
  'uploadEdits[widthInPixels]=2&uploadEdits[heightInPixels]=2',
  'uploadEdits[crop][x]=0&uploadEdits[crop][y]=0&uploadEdits[crop][width]=50&uploadEdits[crop][height]=50&uploadEdits[widthInPixels]=2&uploadEdits[heightInPixels]=2',
  'uploadEdits[focalPoint][x]=10&uploadEdits[focalPoint][y]=90',
]
export const onDisk = () => (existsSync(process.env.MEDIA_DIR!) ? readdirSync(process.env.MEDIA_DIR!) : [])
// What the bucket holds, to compare before and after.
export const bucket = () => [...images].map(([key, i]) => `${key} ${i.type} ${i.body.toString('base64')}`).sort()
export const writes = () => imageRequests.filter((r) => !['GET', 'HEAD'].includes(r.method)).map((r) => `${r.method} ${r.key}`)

export const PRIVATE = () => new RegExp([BUCKET, KEY_ID, SECRET_KEY, imageHost(), 'storage/v1/s3'].map((s) => s.replaceAll('.', '\\.')).join('|'), 'i')
// What pino really writes while `run` runs, after our logger has cleaned it (src/logger.ts).
export const logOf = async (payload: Payload, run: () => Promise<void>) => {
  const stream = (payload.logger as unknown as Record<symbol, { write: (line: string) => unknown }>)[Object.getOwnPropertySymbols(payload.logger).find((s) => s.description === 'pino.stream')!]
  const lines: string[] = []
  const write = vi.spyOn(stream, 'write').mockImplementation((line) => void lines.push(line))
  payload.logger.level = 'trace'
  try {
    await run()
  } finally {
    write.mockRestore()
    payload.logger.level = 'silent'
  }
  return lines
}
