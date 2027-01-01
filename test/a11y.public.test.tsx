import { readFileSync } from 'node:fs'
import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import QuotePage from '../src/app/(frontend)/(site)/corporate/quote/page'
import ConfirmPage, { metadata as confirmMeta } from '../src/app/(frontend)/(site)/notify/confirm/page'
import NotifyPage from '../src/app/(frontend)/(site)/notify/[pillar]/page'
import UnsubscribePage, { metadata as unsubscribeMeta } from '../src/app/(frontend)/(site)/notify/unsubscribe/page'
import { GET as sitemap } from '../src/app/(frontend)/sitemap.xml/route'
import GlobalError from '../src/app/global-error'
import GlobalNotFound from '../src/app/global-not-found'
import SiteError from '../src/app/(frontend)/(site)/error'
import { ErrorView } from '../src/site/ErrorView'
import { a11yProblems } from './a11y'
import { payloadInstance } from './helpers'
import { document, html, LegalPage, NotFound, PillarPage, routes, seed, seedMore, whole, withSettings, type Seed } from './public.helpers'
import { text } from '../src/site/text'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))

let payload: Payload
let s: Seed
let more: Awaited<ReturnType<typeof seedMore>>
let restore: () => Promise<void>
beforeAll(async () => {
  payload = await payloadInstance()
  restore = await withSettings(payload)
  s = await seed(payload)
  more = await seedMore(payload)
})
afterAll(async () => {
  await restore()
  await payload.destroy()
})

// Automatic check on each page type (T1-14). Colour contrast is left to the designer's pass (D-165); the manual
// keyboard and screen reader pass before launch is not something a test can do.
it('the check itself fails a page with no alt text, no label, no language and an empty link', async () => {
  const bad = await a11yProblems('<!DOCTYPE html><html><head><title>t</title></head><body><main><img src="x.png"><input type="text"><a href="/x"></a></main></body></html>')
  expect(bad.map((b) => b.split(':')[0])).toEqual(expect.arrayContaining(['html-has-lang', 'image-alt', 'label', 'link-name']))
})

it('every page type passes', async () => {
  const pages = routes(s).map(([path, Page, props]) => [path, document(Page, props)] as const)
  pages.push(['/pages/<slug>', document(LegalPage, { params: { slug: more.legal } })])
  for (const [path, page] of pages) expect(await a11yProblems(await page), path).toEqual([])
})

it('the page types are not empty: the live rows are on them', async () => {
  const all = (await Promise.all(routes(s).map(([, Page, props]) => document(Page, props)))).join('')
  for (const w of [s.live.course, s.live.partner, s.live.scholarship, s.live.guide, more.key]) expect(all, w).toContain(w)
  expect(await document(LegalPage, { params: { slug: more.legal } })).toContain('Last updated')
})

it('the not found and error pages pass', async () => {
  for (const view of [<NotFound key="n" />, <ErrorView key="e" retry={() => undefined} />]) expect(await a11yProblems(await whole(view))).toEqual([])
})

// The pages Next uses when nothing else can be drawn are whole documents that read no data (the database may be down),
// and "Try again" must call Next's `retry` (it asks the server again), not `reset` (it only redraws the failed page).
it('the not found and error documents are whole, pass, and read no data', async () => {
  const error = new Error('x')
  for (const el of [<GlobalNotFound key="n" />, <GlobalError key="e" error={error} retry={() => undefined} />]) {
    const page = '<!DOCTYPE html>' + html(el)
    expect(page).toContain('<html lang="en">')
    expect(await a11yProblems(page)).toEqual([])
  }
  for (const f of ['global-not-found', 'global-error']) expect(readFileSync(`src/app/${f}.tsx`, 'utf8')).not.toMatch(/payload|site\/data|getPayload/)
  const retry = vi.fn()
  const el = SiteError({ error, retry }) as { props: { retry: unknown } }
  expect(el.props.retry).toBe(retry)
})

// L1-02: the menu is on every page. On an unknown address it holds every link that needs no data.
it('the menu on an unknown address has every fixed link of the site menu', () => {
  const page = html(<GlobalNotFound />)
  for (const href of ['/courses', '/universities', '/scholarships', '/essentials', '/visa', '/guide', '/calculator', '/search']) expect(page, href).toContain(`href="${href}"`)
  expect(page).toContain('href="/"')
  expect(page).toContain(`aria-label="${text.menuLabel}"`)
})

// W10: this page reads nothing, so it cannot know who is signed in. /account sends everybody to the right place.
it('the menu on an unknown address says "Your account", not "Sign in"', () => {
  const page = html(<GlobalNotFound />)
  expect(page).toContain(`<a href="/account">${text.yourAccount}</a>`)
  expect(page).not.toContain(text.signIn)
})

// The lead pages (quote, notify-me) sit inside the site layout. Every link from a pillar page to them must open a real
// page with the menu and footer, one main and one h1, and pass the accessibility check.
it('every link from a pillar page to a lead page opens a whole page inside the site layout', async () => {
  const pillars = await Promise.all(['1', '2', '3', '4', '5'].map((n) => document(PillarPage, { params: { n } })))
  const links = [...new Set(pillars.flatMap((p) => [...p.matchAll(/href="(\/(?:notify|corporate)\/[^"?#]+)"/g)].map((m) => m[1])))]
  expect(links.sort()).toEqual(['/corporate/quote', '/notify/2', '/notify/3', '/notify/5'])
  const pages: Record<string, [(p: never) => unknown, Record<string, string>]> = {
    '/corporate/quote': [QuotePage, {}],
    '/notify/2': [NotifyPage, { pillar: '2' }],
    '/notify/3': [NotifyPage, { pillar: '3' }],
    '/notify/5': [NotifyPage, { pillar: '5' }],
  }
  for (const link of links) {
    const [Page, params] = pages[link]
    const page = await document(Page, { params, searchParams: {} })
    expect(page.match(/<main[ >]/g), `${link}: one main`).toHaveLength(1)
    expect(page.match(/<h1[ >]/g), `${link}: one h1`).toHaveLength(1)
    expect(page, `${link}: the menu`).toContain(`aria-label="${text.menuLabel}"`)
    expect(page, `${link}: the footer`).toContain(`aria-label="${text.footerLabel}"`)
    expect(await a11yProblems(page), link).toEqual([])
  }
})

it('the confirm and unsubscribe pages pass, are not indexed and are not in the sitemap; the sign-up pages are in it', async () => {
  const token = 'a'.repeat(43)
  for (const Page of [ConfirmPage, UnsubscribePage]) {
    const page = await document(Page, { searchParams: { token } })
    expect(page.match(/<main[ >]/g)).toHaveLength(1)
    expect(await a11yProblems(page)).toEqual([])
  }
  expect(confirmMeta.robots).toEqual({ index: false })
  expect(unsubscribeMeta.robots).toEqual({ index: false })
  const xml = await (await sitemap()).text()
  expect(xml).not.toMatch(/notify\/(confirm|unsubscribe)/)
  for (const path of ['/corporate/quote', '/notify/2', '/notify/3', '/notify/5']) expect(xml, path).toContain(`${path}</loc>`)
})
