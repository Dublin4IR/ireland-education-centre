import config from '@payload-config'
import { unstable_getResponseFromNextConfig } from 'next/experimental/testing/server'
import { NextRequest } from 'next/server'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import nextConfig from '../next.config.mjs'
import { readSettings, uploadOrigin } from '../src/documents/settings'
// Not a public export of Payload: if an upgrade moves it, find the script again (RootLayout) and check the hash.
import { ResolveThemeOnClient } from '../node_modules/@payloadcms/next/dist/layouts/Root/ResolveThemeOnClient.js'
import { policy, proxy } from '../src/proxy'
import { s3 } from '../src/documents/storage'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

const ask = (path: string, headers: Record<string, string> = {}) => proxy(new NextRequest(`http://localhost${path}`, { headers }))
const csp = (res: Response) => res.headers.get('content-security-policy') ?? ''
const directive = (value: string, name: string) => value.split('; ').find((d) => d.startsWith(`${name} `))
afterEach(() => vi.unstubAllEnvs())

describe('fixed headers (next.config.mjs)', () => {
  it.each(['/', '/courses/a/b', '/admin', '/admin/login', '/api/users/me', '/go/x', '/api/go/x', '/account', '/no-such-page', '/robots.txt', '/favicon.ico'])('%s', async (path) => {
    const { headers } = await unstable_getResponseFromNextConfig({ url: `http://localhost:3000${path}`, nextConfig })
    expect(headers.get('x-content-type-options')).toBe('nosniff')
    expect(headers.get('x-frame-options')).toBe('DENY')
    expect(headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=()')
    // Stricter for the account pages, whose address can hold a token, and for the counted links to other sites.
    expect(headers.get('referrer-policy')).toBe(/^\/(account|go|api\/go)/.test(path) ? 'no-referrer' : 'strict-origin-when-cross-origin')
  })
})

describe('Content-Security-Policy (src/proxy.ts)', () => {
  it.each([['/', 200], ['/admin', 200], ['/account/sign-in', 200], ['/api/users/me', 200], ['/courses/', 308], ['/pages/%ZZ', 400], ['/robots.txt', 200], ['/favicon.ico', 200]])('%s has one, whatever the answer', (path, status) => {
    const res = ask(path)
    expect(res.status).toBe(status)
    const value = csp(res)
    expect(directive(value, 'default-src')).toBe("default-src 'self'")
    expect(directive(value, 'script-src')).toMatch(/^script-src 'self' 'nonce-[\w-]{36}' 'strict-dynamic' 'sha256-[\w+/]{43}='$/)
    for (const rule of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'"]) expect(value).toContain(rule)
  })
  it('the nonce is new each time, and the page is told the same one', () => {
    const [a, b] = [ask('/'), ask('/')]
    expect(csp(a)).not.toBe(csp(b))
    expect(a.headers.get('x-middleware-request-content-security-policy')).toBe(csp(a))
  })
  it('a visitor cannot choose the policy or the nonce', () => {
    const res = ask("/x?a='nonce-evil'; script-src *", { 'content-security-policy': "script-src 'nonce-evil' *", 'x-nonce': 'evil' })
    expect(csp(res)).not.toMatch(/evil|\*/)
    expect(res.headers.get('x-middleware-request-content-security-policy')).toBe(csp(res))
  })
  it('the rest of the request still reaches the page', () => {
    const res = ask('/account', { cookie: 'a=1', origin: 'http://localhost' })
    expect(res.headers.get('x-middleware-request-cookie')).toBe('a=1')
    expect(res.headers.get('x-middleware-request-origin')).toBe('http://localhost')
    expect(res.headers.get('x-pathname')).toBe('/account')
  })
  it('eval is for `next dev` only', () => {
    expect(policy('n')).not.toContain('unsafe-eval')
    vi.stubEnv('NODE_ENV', 'development')
    expect(policy('n')).toContain("'unsafe-eval'")
  })
  it("the admin's own light or dark script may run", () => {
    const script = ResolveThemeOnClient({ serverTheme: 'light' }).props.dangerouslySetInnerHTML.__html as string
    expect(directive(policy('n'), 'script-src')).toContain(`'sha256-${createHash('sha256').update(script).digest('base64')}'`)
  })
  // A nonce here would switch 'unsafe-inline' off, and the hidden trap fields of the forms would show.
  it('style attributes keep working', () => {
    expect(directive(policy('n'), 'style-src')).toBe("style-src 'self' 'unsafe-inline'")
  })
})

describe('the address files are uploaded to', () => {
  const env = { DOCS_S3_BUCKET: 'iec-test-docs', DOCS_S3_REGION: 'eu-west-1', DOCS_S3_ACCESS_KEY_ID: 'test', DOCS_S3_SECRET_ACCESS_KEY: 'test' }
  const signed = async (client: S3Client, Bucket: string) => new URL(await getSignedUrl(client, new PutObjectCommand({ Bucket, Key: 'docs/a.pdf' }))).origin

  it('is the one in a real signed link', async () => {
    const real = readSettings(env)!
    expect(uploadOrigin(env)).toBe(await signed(new S3Client(real.config), real.bucket)) // signing needs no network
    expect(uploadOrigin()).toBe(await signed(s3(), readSettings()!.bucket)) // the fake of test/setup.ts
    expect(directive(policy('n', uploadOrigin(env)), 'connect-src')).toBe("connect-src 'self' https://iec-test-docs.s3.eu-west-1.amazonaws.com")
  })
  it('is absent when uploads are off, or half set', () => {
    expect(uploadOrigin({ ...env, DOCS_S3_REGION: undefined })).toBeNull()
    expect(uploadOrigin({ ...env, DOCS_S3_ENDPOINT: 'https://evil.example' })).toBeNull()
    expect(directive(policy('n', null), 'connect-src')).toBe("connect-src 'self'")
  })
})

it('no hash of a staff email goes to gravatar.com', async () => {
  expect((await config).admin.avatar).toBe('default')
})

// It runs on every request, so it may not cost anything a visitor could notice.
it('takes under 1 ms a request', () => {
  const request = new NextRequest('http://localhost/courses', { headers: { cookie: 'a=1' } })
  for (let i = 0; i < 200; i++) proxy(request)
  const start = performance.now()
  for (let i = 0; i < 1000; i++) proxy(request)
  expect((performance.now() - start) / 1000).toBeLessThan(1)
})
