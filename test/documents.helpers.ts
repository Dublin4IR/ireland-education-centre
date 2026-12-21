import config from '@payload-config'
import { handleEndpoints } from 'payload'
import { checkAnswer } from './openapi'
import { CLEAN, objects } from './fakeS3'
import type { Browser } from './http'

// The three steps the student page takes (src/app/(frontend)/account/_lib/forms.tsx `upload`), as any caller could.

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n')
export const randomName = () => `${crypto.randomUUID()}.pdf`

// A student (cookie) or a staff Browser, which carries its 2-step cookies itself.
export type Who = { cookie?: string } | Browser | null
const isBrowser = (who: Who): who is Browser => !!who && 'visit' in who

// Any request, with the answer checked against openapi.json when it is JSON. `redirect` answers are not followed.
export const raw = async (who: Who, method: string, path: string, body?: BodyInit, headers: Record<string, string> = {}) => {
  const base: Record<string, string> = { origin: 'http://localhost:3000', ...(who && !isBrowser(who) && who.cookie ? { cookie: who.cookie } : {}), ...headers }
  const make = () => new Request(`http://localhost:3000/api${path}`, { method, headers: isBrowser(who) ? who.headers(base) : base, body })
  const res = isBrowser(who) ? await who.visit(() => handleEndpoints({ config, request: make() })) : await handleEndpoints({ config, request: make() })
  const type = res.headers.get('content-type')?.split(';')[0]
  const json = type === 'application/json' ? await res.json() : null
  if (json) checkAnswer(method, path, res.status, json)
  return { status: res.status, json, location: res.headers.get('location') }
}
const send = (who: Who, path: string, body: unknown) => raw(who, 'POST', path, JSON.stringify(body), { 'content-type': 'application/json' })

export const askLink = (who: Who, more: Record<string, unknown> = {}) =>
  send(who, '/storage-s3-generate-signed-url', { collectionSlug: 'student-documents', filename: randomName(), mimeType: 'application/pdf', filesize: PDF.length, ...more })

export type Link = { url: string; filename: string; clientUploadContext: unknown }
export const put = (link: Link, bytes: Buffer = PDF, type = 'application/pdf') =>
  fetch(link.url, { method: 'PUT', headers: { 'content-type': type, 'if-none-match': '*' }, body: new Uint8Array(bytes) })

export const record = (who: Who, link: Link, fields: Record<string, unknown>, file: Record<string, unknown> = {}, query = '') => {
  const form = new FormData()
  form.append('file', JSON.stringify({ filename: link.filename, mimeType: 'application/pdf', size: PDF.length, clientUploadContext: link.clientUploadContext, ...file }))
  form.append('_payload', JSON.stringify(fields))
  return raw(who, 'POST', `/student-documents${query}`, form)
}

// All three. Throws unless each step worked; returns the new row's id and its storage key.
export const upload = async (who: Who, application: string, docType = 'passport_photo_page', originalName = 'My passport.pdf') => {
  const link = await askLink(who)
  if (link.status !== 200) throw new Error(`link: ${link.status} ${JSON.stringify(link.json)}`)
  const sent = await put(link.json)
  if (!sent.ok) throw new Error(`put: ${sent.status}`)
  const made = await record(who, link.json, { application, docType, originalName })
  if (made.status !== 201) throw new Error(`create: ${made.status} ${JSON.stringify(made.json)}`)
  return { id: made.json.doc.id as string, filename: made.json.doc.filename as string, key: keyFor(link.json) }
}
export const keyFor = (link: Link) => decodeURIComponent(new URL(link.url).pathname.split('/').slice(2).join('/'))

// What GuardDuty would do to the object.
export const scan = (key: string, status: string = CLEAN.GuardDutyMalwareScanStatus) => {
  const object = objects.get(key)
  if (!object) throw new Error(`no object ${key}`)
  object.tags = { GuardDutyMalwareScanStatus: status }
}

export const open = (who: Who, filename: string) => raw(who, 'GET', `/student-documents/file/${encodeURIComponent(filename)}`)
export const removeDoc = (who: Who, id: string) => send(who, `/student-documents/${id}/delete`, {})
