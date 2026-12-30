import { createLocalReq, type Payload } from 'payload'
import type { ReactNode } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { payloadInstance } from './helpers'

// The two 2-step pages as the panel makes them: the first view that the finished config has for the address, with the words of the
// finished config. The page shell and Payload's components need a browser build, so they are simple stand-ins.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('@payloadcms/next/templates', () => ({ MinimalTemplate: ({ children }: { children: ReactNode }) => <main>{children}</main> }))
vi.mock('@payloadcms/ui', () => ({
  Button: ({ children }: { children: ReactNode }) => <button type="button">{children}</button>,
  CopyToClipboard: () => null, // beside the secret of the setup page
  toast: { success: vi.fn(), error: vi.fn() },
  useAuth: () => ({ user: null, logOut: vi.fn() }),
  useConfig: () => ({ config: { routes: { api: '/api', admin: '/admin' }, serverURL: '' } }),
  useRouteTransition: () => ({ startRouteTransition: (run: () => void) => run() }),
  useTranslation: () => ({ t: (key: string) => key }),
}))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }))

let payload: Payload
beforeAll(async () => void (payload = await payloadInstance()))
afterAll(() => payload.destroy())

type Path = '/verify-totp' | '/setup-totp'
type Named = string | { path: string; exportName?: string; serverProps?: object }
const EMAIL = "o'neill+2step@test.invalid"
const page = async (path: Path, searchParams: object = {}) => {
  const views = Object.values(payload.config.admin.components.views ?? {}) as { path?: string; Component: Named }[]
  const { Component } = views.find((v) => v.path === path)! // Payload takes the first one too
  const [named, props] = typeof Component === 'string' ? [Component, {}] : [Component.path, Component.serverProps]
  const [file, name = (Component as { exportName?: string }).exportName ?? 'default'] = named.split('#')
  const from = file.startsWith('payload-totp/') ? file : `../src${file}.tsx`
  const View = ((await import(/* @vite-ignore */ from)) as Record<string, (props: object) => ReactNode>)[name]
  const req = await createLocalReq({}, payload)
  req.user = { id: 'u1', collection: 'users', email: EMAIL, hasTotp: path === '/verify-totp', _strategy: 'local-jwt' } as never
  const args = { ...props, i18n: req.i18n, payload, user: req.user, initPageResult: { req }, params: { segments: [path.slice(1)] }, searchParams }
  const stream = await renderToReadableStream(<View {...args} />)
  await stream.allReady
  const html = await new Response(stream).text()
  const text = html.replace(/<!--.*?-->/g, '').replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replaceAll('&quot;', '"').replaceAll('&amp;', '&').replace(/\s+/g, ' ')
  return { html, text }
}

describe.each<Path>(['/verify-totp', '/setup-totp'])('L1 the page %s', (path) => {
  it('is there and asks for the code', async () => {
    expect((await page(path)).html).toMatch(/<form[\s\S]*<input/)
  })
  it('names the email of the person signed in', async () => {
    expect((await page(path)).text).toContain(EMAIL)
  })
  it('has a "Sign out" button', async () => {
    expect((await page(path)).html).toMatch(/<button[^>]*>(<[^>]+>|\s)*Sign out(<[^>]+>|\s)*<\/button>/i)
  })
  it('says what to do about a lost or new phone', async () => {
    const { text } = await page(path)
    expect(text).toMatch(/lost your phone/i)
    expect(text).toMatch(/new one|new phone/i)
    expect(text).toMatch(/another admin can reset your 2-step login/i)
  })
  it('writes no hostile way back into the page', async () => {
    for (const back of ['javascript:alert(1)', 'https://evil.example/admin', '"><img src=x onerror=alert(1)>', ['https://evil.example', '/admin']]) {
      expect((await page(path, { back, redirect: back })).html).not.toMatch(/javascript:|evil\.example|onerror/)
    }
  })
})

it('L5 the setup page says, without a fault first, that an earlier entry in the app is worth nothing', async () => {
  const { text } = await page('/setup-totp')
  expect(text).toMatch(/opened this page before|reloaded|loaded this page again/i)
  expect(text).toMatch(/delete the old IEC entry/i)
  expect(text).toMatch(/scan (this|the new) (qr )?code/i)
})
it('L5 the code page, which has no QR code, does not speak of scanning', async () => {
  expect((await page('/verify-totp')).text).not.toMatch(/\bscan|QR|old IEC entry/i)
})
