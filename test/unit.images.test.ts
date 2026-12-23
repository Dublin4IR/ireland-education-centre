import { describe, expect, it } from 'vitest'
import { imageMode, readImageSettings, safeName } from '../src/media/storage'
import { VALID_KEY } from './fakeImages'

// The pure parts of image storage: no database, no network, no browser. The codes are the criteria of the brief.

const ALL = {
  MEDIA_S3_BUCKET: 'b',
  MEDIA_S3_REGION: 'eu-west-1',
  MEDIA_S3_ENDPOINT: 'https://ref.storage.supabase.invalid/storage/v1/s3',
  MEDIA_S3_ACCESS_KEY_ID: 'k',
  MEDIA_S3_SECRET_ACCESS_KEY: 's',
}
const NONE = Object.fromEntries(Object.keys(ALL).map((k) => [k, ''])) // as .env.example leaves them
const BAD = [
  'http://ref.storage.supabase.invalid/storage/v1/s3',
  'http://127.0.0.1.example.invalid:9000',
  'http://localhost@example.invalid/x',
  'http://10.0.0.1:9000',
  'http://169.254.169.254',
  'ftp://127.0.0.1/x',
  'ftp://ref.storage.supabase.invalid',
  'file:///etc/passwd',
  'ref.storage.supabase.invalid',
  'not an address',
]
const LOCAL = ['http://127.0.0.1:9000/storage/v1/s3', 'http://localhost:9000', 'http://[::1]:9000']

describe('the settings', () => {
  it('E5 all five give the bucket and the client settings', () => {
    expect(readImageSettings(ALL)).toMatchObject({
      bucket: 'b',
      config: {
        region: 'eu-west-1',
        endpoint: ALL.MEDIA_S3_ENDPOINT,
        credentials: { accessKeyId: 'k', secretAccessKey: 's' },
        forcePathStyle: true,
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      },
    })
    for (const endpoint of LOCAL) expect(readImageSettings({ ...ALL, MEDIA_S3_ENDPOINT: endpoint })?.config, endpoint).toMatchObject({ endpoint, forcePathStyle: true })
  })

  // Our own `requestHandler` takes the place of the plugin's, so its agents are said again here.
  it('E9 a request to storage has a time limit and one retry, and connections are kept and shared as before', () => {
    const agent = { keepAlive: true, maxSockets: 100 }
    expect(readImageSettings(ALL)?.config).toMatchObject({
      maxAttempts: 2,
      requestHandler: { connectionTimeout: 3_000, requestTimeout: 10_000, throwOnRequestTimeout: true, httpAgent: agent, httpsAgent: agent },
    })
  })

  it.each(Object.keys(ALL))('E5 without %s there are none, missing or empty', (key) => {
    expect(readImageSettings({ ...ALL, [key]: undefined })).toBeNull()
    expect(readImageSettings({ ...ALL, [key]: '' })).toBeNull()
  })

  it.each(BAD)('E5 the endpoint %s is refused', (endpoint) => expect(readImageSettings({ ...ALL, MEDIA_S3_ENDPOINT: endpoint })).toBeNull())

  it('E5 none at all, and the settings of the student documents do not count', () => {
    expect(readImageSettings({})).toBeNull()
    expect(readImageSettings({ DOCS_S3_BUCKET: 'b', DOCS_S3_REGION: 'r', DOCS_S3_ACCESS_KEY_ID: 'k', DOCS_S3_SECRET_ACCESS_KEY: 's', DOCS_S3_ENDPOINT: LOCAL[0] })).toBeNull()
  })
})

describe('the mode', () => {
  it('E5 bucket when complete, on Vercel or not', () => {
    expect(imageMode(ALL)).toBe('bucket')
    expect(imageMode({ ...ALL, VERCEL: '1' })).toBe('bucket')
  })
  it('E5 a laptop with nothing set, or with empty lines from .env.example, uses its disk; Vercel is off', () => {
    for (const none of [{}, NONE]) {
      expect(imageMode(none)).toBe('disk')
      expect(imageMode({ ...none, VERCEL: '1' })).toBe('off')
    }
  })
  it.each(Object.keys(ALL))('E5 half set is off: without %s, or with only it', (key) => {
    for (const env of [{ ...ALL, [key]: '' }, { ...ALL, [key]: undefined }, { [key]: ALL[key as keyof typeof ALL] }]) {
      expect(imageMode(env)).toBe('off')
      expect(imageMode({ ...env, VERCEL: '1' })).toBe('off')
    }
  })
  it.each(BAD)('E5 a bad endpoint is off, not the disk: %s', (endpoint) => expect(imageMode({ ...ALL, MEDIA_S3_ENDPOINT: endpoint })).toBe('off'))
})

describe('safeName', () => {
  it.each([
    ['logo.png', 'logo.png'],
    ['UCD_logo-2.final.png', 'UCD_logo-2.final.png'],
    ['Átha.png', 'Atha.png'],
    ['Átha Cliath.png', 'Atha-Cliath.png'],
    ['A\u0301tha.png', 'Atha.png'], // the accent as a letter of its own, as a Mac writes it
    ['my   logo.png', 'my-logo.png'],
    ['a%20b.png', 'a-20b.png'],
    ['a#b?c.png', 'a-b-c.png'],
    ['a/b.png', 'a-b.png'],
    ['UCD লোগো 2.png', 'UCD-2.png'],
    ['.hidden.png', 'hidden.png'],
    ['-x.png', 'x.png'],
    ['লোগো.png', 'image.png'],
    ['شعار.jpg', 'image.jpg'],
    ['😀.webp', 'image.webp'],
    ['%.png', 'image.png'],
    ['.png', 'image.png'],
  ])('E1 %s becomes %s', (name, want) => expect(safeName(name)).toBe(want))

  it.each([
    'é'.repeat(300) + '.jpg', 'x'.repeat(300) + '.png', 'লো'.repeat(300) + '.png', 'a.' + 'x'.repeat(300), 'x'.repeat(300), '../../etc/passwd.png', '..\\..\\x.png', '..', '.', '', ' ', '-.-', '...png',
    '--..--a.png', 'a\u0000b.png', 'a\r\nb.png', 'a&b=c+d;e:f,g@h!i*j\'k(l)$m.png', 'ß ø ł.png', '"quoted".png', '<script>.png', 'logo.پ', 'a\u202egnp.exe.png', '\ud800.png',
  ])('E1 %j comes out safe', (name) => {
    const safe = safeName(name)
    expect(safe).toMatch(/^[A-Za-z0-9_][A-Za-z0-9._-]*$/) // not empty, no leading dot or dash
    expect(safe).toMatch(VALID_KEY) // Supabase's own rule
    expect(encodeURIComponent(safe)).toBe(safe)
    expect(safe.length).toBeLessThanOrEqual(100)
  })

  it('E1 a long name keeps its start and its extension', () => {
    expect(safeName('x'.repeat(300) + '.png')).toMatch(/^x{50,}\.png$/)
    expect(safeName('é'.repeat(300) + '.jpg')).toMatch(/^e{50,}\.jpg$/)
  })
})
