import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { crc32 } from 'node:zlib'

// A small stand-in for the AWS S3 bucket of student documents (C11), so no test reaches AWS. Path-style addresses
// (/bucket/key), one bucket. It copies what the real bucket does that our code relies on:
// - the bucket policy: nobody reads an object (GET or HEAD) before GuardDuty tagged it NO_THREATS_FOUND;
// - presigned links expire (X-Amz-Date plus X-Amz-Expires), and a signed checksum must match the body;
// - If-None-Match: * refuses to overwrite.
// It does NOT check signatures: a test cannot forge a link here and learn that AWS would refuse it.
// Also runs on its own for trying the app by hand: `node test/fakeS3.ts 9090` (CORS open, any bucket name).

export type Stored = { body: Buffer; type: string; tags: Record<string, string>; modified: Date }
export const objects = new Map<string, Stored>() // by key, without the bucket
export const seen: string[] = [] // "GET docs/..." for every request, so a test can say what was read
export const CLEAN = { GuardDutyMalwareScanStatus: 'NO_THREATS_FOUND' }

// Set by a test: the requests that fail, by their line in `seen`, and how. Status 0 cuts the connection, -1 never answers. `breakS3()` mends all.
type Fault = { when: (line: string) => boolean; status: number }
let faults: Fault[] = []
export const breakS3 = (...f: Fault[]) => void (faults = f)

const xml = (res: ServerResponse, status: number, body: string) => {
  res.writeHead(status, { 'content-type': 'application/xml' }).end(`<?xml version="1.0" encoding="UTF-8"?>${body}`)
}
const error = (res: ServerResponse, status: number, code: string) => xml(res, status, `<Error><Code>${code}</Code><Message>${code}</Message></Error>`)
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const read = async (req: IncomingMessage) => {
  const parts: Buffer[] = []
  for await (const part of req) parts.push(part as Buffer)
  return Buffer.concat(parts)
}
// 20261218T101500Z
const amzDate = (s: string) => Date.parse(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T${s.slice(9, 11)}:${s.slice(11, 13)}:${s.slice(13, 15)}Z`)

const handle = async (req: IncomingMessage, res: ServerResponse) => {
  res.setHeader('access-control-allow-origin', '*')
  res.setHeader('access-control-expose-headers', 'etag')
  if (req.method === 'OPTIONS') {
    return res.writeHead(204, { 'access-control-allow-methods': 'GET, PUT, HEAD', 'access-control-allow-headers': '*' }).end()
  }
  const url = new URL(req.url ?? '/', 'http://fake')
  const q = url.searchParams
  const [, , ...rest] = url.pathname.split('/') // "", bucket, key...
  const key = decodeURIComponent(rest.join('/'))
  const line = `${req.method} ${key}${q.has('tagging') ? '?tagging' : ''}`
  seen.push(line)
  const body = await read(req)
  const fault = faults.find((f) => f.when(line))
  if (fault?.status === 0) return void res.destroy()
  if (fault?.status === -1) return
  // Like AWS's own words, these name the bucket and the key, so a test sees them where they may not come.
  if (fault) return xml(res, fault.status, `<Error><Code>${fault.status < 500 ? 'AccessDenied' : 'InternalError'}</Code><Message>Failed for ${esc(url.pathname)}</Message><Key>${esc(key)}</Key></Error>`)

  const date = q.get('X-Amz-Date')
  if (date && Date.now() > amzDate(date) + Number(q.get('X-Amz-Expires')) * 1000) return error(res, 403, 'AccessDenied')

  if (!key && req.method === 'GET' && q.get('list-type') === '2') {
    const prefix = q.get('prefix') ?? ''
    const found = [...objects].filter(([k]) => k.startsWith(prefix))
    const contents = found.map(([k, o]) => `<Contents><Key>${esc(k)}</Key><LastModified>${o.modified.toISOString()}</LastModified><Size>${o.body.length}</Size></Contents>`)
    return xml(res, 200, `<ListBucketResult><Name>b</Name><Prefix>${esc(prefix)}</Prefix><KeyCount>${found.length}</KeyCount><IsTruncated>false</IsTruncated>${contents.join('')}</ListBucketResult>`)
  }
  const object = objects.get(key)
  if (q.has('tagging')) {
    if (!object) return error(res, 404, 'NoSuchKey')
    if (req.method === 'PUT') {
      object.tags = Object.fromEntries([...body.toString().matchAll(/<Key>(.*?)<\/Key>\s*<Value>(.*?)<\/Value>/g)].map((m) => [m[1], m[2]]))
      return res.writeHead(200).end()
    }
    const tags = Object.entries(object.tags).map(([k, v]) => `<Tag><Key>${esc(k)}</Key><Value>${esc(v)}</Value></Tag>`)
    return xml(res, 200, `<Tagging><TagSet>${tags.join('')}</TagSet></Tagging>`)
  }
  if (req.method === 'PUT') {
    if (req.headers['if-none-match'] === '*' && object) return error(res, 412, 'PreconditionFailed')
    const sum = q.get('x-amz-checksum-crc32') ?? req.headers['x-amz-checksum-crc32']
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(body))
    if (sum && sum !== crc.toString('base64')) return error(res, 400, 'BadDigest')
    objects.set(key, { body, type: String(req.headers['content-type'] ?? 'application/octet-stream'), tags: {}, modified: new Date() })
    return res.writeHead(200, { etag: '"fake"' }).end()
  }
  if (req.method === 'DELETE') {
    objects.delete(key)
    return res.writeHead(204).end()
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    if (!object) return req.method === 'HEAD' ? res.writeHead(404).end() : error(res, 404, 'NoSuchKey')
    if (object.tags.GuardDutyMalwareScanStatus !== CLEAN.GuardDutyMalwareScanStatus) {
      return req.method === 'HEAD' ? res.writeHead(403).end() : error(res, 403, 'AccessDenied')
    }
    const range = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.range ?? ''))
    const size = object.body.length
    const [from, to] = range ? [Number(range[1]), Math.min(range[2] ? Number(range[2]) : size - 1, size - 1)] : [0, size - 1]
    const part = object.body.subarray(from, to + 1)
    res.writeHead(range ? 206 : 200, {
      'content-type': object.type,
      'content-length': part.length,
      etag: '"fake"',
      'last-modified': object.modified.toUTCString(),
      ...(range ? { 'content-range': `bytes ${from}-${to}/${size}` } : {}),
    })
    return res.end(req.method === 'HEAD' ? undefined : part)
  }
  error(res, 405, 'MethodNotAllowed')
}

export const startFakeS3 = (port = 0) =>
  new Promise<string>((resolve) => {
    const server = createServer((req, res) => void handle(req, res).catch(() => error(res, 500, 'InternalError')))
    server.listen(port, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`))
    if (!import.meta.main) server.unref() // tests end without closing it
  })

// The settings the app reads (src/documents/storage.ts), pointing at a fake started here.
export const useFakeS3 = async () => {
  Object.assign(process.env, {
    DOCS_S3_BUCKET: 'student-docs',
    DOCS_S3_REGION: 'eu-west-1',
    DOCS_S3_ACCESS_KEY_ID: 'fake-key-id',
    DOCS_S3_SECRET_ACCESS_KEY: 'fake-secret',
    DOCS_S3_ENDPOINT: await startFakeS3(),
  })
}

if (import.meta.main) console.log(`fake S3 at ${await startFakeS3(Number(process.argv[2] ?? 9090))}`)
