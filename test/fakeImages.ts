import { createHash } from 'node:crypto'
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// A small stand-in for the private Supabase Storage bucket of public images, spoken to over Supabase's S3 protocol, so
// no test reaches Supabase. Apart from test/fakeS3.ts (student documents, AWS), which has other rules. It copies what
// supabase/storage does (read 23 Dec 2026: src/storage/limits.ts, src/storage/protocols/s3/s3-handler.ts,
// src/http/routes/s3/error-handler.ts) and our code meets:
// - the address has a path of its own before the bucket (/storage/v1/s3);
// - a PUT with a key outside the allowed characters is `InvalidKey`, 400;
// - a DELETE of a key that is not there is 204; a HEAD answers 404 with no body, a GET with `NoSuchKey`;
// - an error names the bucket and key in `Resource`, which the AWS client copies onto the error it throws.
// It does NOT check signatures or the region, only that the key id is the images' own. Whether the real service signs,
// answers ranges and quotes its ETag the same way is known only once a real bucket is tried.

export type Image = { body: Buffer; type: string; modified: Date }
export type Asked = { method: string; key: string; headers: IncomingHttpHeaders }
export const images = new Map<string, Image>() // by key, without the bucket
export const imageRequests: Asked[] = []
export const asked = () => imageRequests.map((r) => `${r.method} ${r.key}`)

export const BUCKET = 'fake-site-images'
export const KEY_ID = 'fake-image-key-id'
export const SECRET_KEY = 'fake-image-secret'
const BASE = '/storage/v1/s3'
export const VALID_KEY = /^[A-Za-z0-9_/!.*'() &$=@;:+,?-]*$/

// Set by a test: the methods that fail (all of them when left out) and how. `mendImages` puts everything right again.
type Fault = { status: number; code: string; methods?: string[] }
let fault: Fault | null = null
export const breakImages = (f: Fault) => void (fault = f)

// A storage that takes the connection and reads the request, but answers late, or never (`Infinity`). Each rule says for which
// requests, so slow and healthy ones can run side by side.
type Wait = { ms: number; when: (method: string, key: string) => boolean }
let waits: Wait[] = []
const stalled = new Set<ServerResponse>()
export const delayImages = (...rules: Wait[]) => void (waits = rules)
const waitFor = ({ method = '', url = '/' }: IncomingMessage) => {
  const key = decodeURIComponent(new URL(url, 'http://fake').pathname.slice(BASE.length + 1).split('/').slice(1).join('/'))
  return waits.find((w) => w.when(method, key))?.ms ?? 0
}

const error = (req: IncomingMessage, res: ServerResponse, status: number, code: string) => {
  const resource = (req.url ?? '').split('?')[0].replace(BASE, '').split('/').filter(Boolean).join('/')
  const body = `<?xml version="1.0" encoding="UTF-8"?><Error><Resource>${resource}</Resource><Code>${code}</Code><Message>${code}</Message></Error>`
  res.writeHead(status, { 'content-type': 'application/xml' }).end(req.method === 'HEAD' ? undefined : body)
}

const handle = async (req: IncomingMessage, res: ServerResponse) => {
  const wait = waitFor(req)
  const parts: Buffer[] = []
  for await (const part of req) parts.push(part as Buffer)
  const body = Buffer.concat(parts)
  const { pathname } = new URL(req.url ?? '/', 'http://fake')
  const [bucket, ...rest] = pathname.startsWith(`${BASE}/`) ? pathname.slice(BASE.length + 1).split('/') : ['']
  const key = decodeURIComponent(rest.join('/'))
  imageRequests.push({ method: req.method ?? '', key, headers: req.headers })
  if (wait === Infinity) return void stalled.add(res)
  if (wait) await new Promise((resolve) => setTimeout(resolve, wait))
  if (!String(req.headers.authorization).includes(`Credential=${KEY_ID}/`)) return error(req, res, 403, 'InvalidAccessKeyId')
  if (fault && (!fault.methods || fault.methods.includes(req.method ?? ''))) return error(req, res, fault.status, fault.code)
  if (bucket !== BUCKET) return error(req, res, 404, 'NoSuchBucket')

  if (req.method === 'PUT') {
    if (!key || !VALID_KEY.test(key)) return error(req, res, 400, 'InvalidKey')
    images.set(key, { body, type: String(req.headers['content-type'] ?? 'application/octet-stream'), modified: new Date() })
    return res.writeHead(200, { etag: etag(body) }).end()
  }
  if (req.method === 'DELETE') {
    images.delete(key)
    return res.writeHead(204).end()
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return error(req, res, 405, 'MethodNotAllowed')
  const image = images.get(key)
  if (!image) return error(req, res, 404, 'NoSuchKey')
  const size = image.body.length
  const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''))
  const [from, to] = range ? [Number(range[1]), Math.min(range[2] ? Number(range[2]) : size - 1, size - 1)] : [0, size - 1]
  if (from > to) return error(req, res, 400, 'InvalidRange')
  const part = image.body.subarray(from, to + 1)
  res.writeHead(range ? 206 : 200, {
    'content-type': image.type,
    'content-length': part.length,
    etag: etag(image.body),
    'last-modified': image.modified.toUTCString(),
    ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}),
  })
  res.end(req.method === 'HEAD' ? undefined : part)
}
const etag = (body: Buffer) => `"${createHash('md5').update(body).digest('hex')}"`

const server = createServer((req, res) => void handle(req, res).catch(() => error(req, res, 500, 'InternalError')))
// Before a large file the client asks whether to go on. A storage that stalls does not answer that either.
server.on('checkContinue', (req, res) => {
  if (waitFor(req) !== Infinity) res.writeContinue()
  server.emit('request', req, res)
})
let port = 0
const listen = () =>
  new Promise<void>((resolve) => {
    server.listen(port, '127.0.0.1', () => {
      port = (server.address() as AddressInfo).port
      server.unref() // tests end without closing it
      resolve()
    })
  })

// Nobody answers at the address at all, as with a wrong address or an outage.
export const stopImages = () =>
  new Promise<void>((resolve) => {
    server.close(() => resolve())
    server.closeAllConnections()
  })
export const mendImages = async () => {
  fault = null
  waits = []
  for (const res of stalled) res.destroy()
  stalled.clear()
  if (!server.listening) await listen()
}
export const imageHost = () => `127.0.0.1:${port}`

// The settings the app reads (src/media/storage.ts), pointing at a fake started here.
export const useFakeImages = async () => {
  await listen()
  Object.assign(process.env, {
    MEDIA_S3_BUCKET: BUCKET,
    MEDIA_S3_REGION: 'eu-west-1',
    MEDIA_S3_ENDPOINT: `http://${imageHost()}${BASE}`,
    MEDIA_S3_ACCESS_KEY_ID: KEY_ID,
    MEDIA_S3_SECRET_ACCESS_KEY: SECRET_KEY,
  })
}
