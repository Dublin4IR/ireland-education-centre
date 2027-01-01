import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { leadCounts, privacyLogOf } from '../src/leads/data'
import { askedAtLogin } from '../src/staff/back'

// The admin views skip Payload's access rules and ask for themselves, so each is rendered here for every kind of person.
// The page shell and Payload's components need a browser build, so they are passthrough stubs; the check is on what
// the view puts inside.
vi.mock('@payloadcms/next/templates', () => ({ DefaultTemplate: ({ children }: { children: unknown }) => children }))
vi.mock('@payloadcms/ui', () => ({ Gutter: ({ children }: { children: unknown }) => children }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('../src/leads/data', async (original) => ({
  ...(await original<object>()),
  privacyLogOf: vi.fn(async () => [
    { id: '3', at: '2026-12-21T10:00:00.000Z', by: 'Ann Admin', action: 'delete', format: null, account_id: null, counts: { quoteRequests: 2, signups: 1 }, reference: 'REQ-014' },
    { id: '2', at: '2026-12-21T09:00:00.000Z', by: 'Ann Admin', action: 'delete', format: null, account_id: 'the-account-id', counts: null, reference: 'REQ-013' },
    { id: '1', at: '2026-12-21T08:00:00.000Z', by: null, action: 'export', format: 'pdf', account_id: 'the-account-id', counts: null, reference: 'REQ-013' },
  ]),
  leadCounts: vi.fn(async () => ({ quotesByStatus: { new: 7, contacted: 0, won: 0, lost: 0 }, signupsByPillar: { '5': { total: 3, confirmed: 1 } }, clicksByKind: { partner_course: { total: 12, last30Days: 4 } }, accountsByKind: { student: 41, company: 2 }, applicationsByStatus: { sent: 9, offer_received: 0 } })),
}))

const { CountsView, CountsLink } = await import('../src/components/CountsView')
const { LeadsPrivacyView, LeadsPrivacyLink } = await import('../src/components/LeadsPrivacyView')

const render = async (view: (p: never) => unknown, user: object | null, searchParams: object = {}) => {
  const props = { initPageResult: { req: { user, payload: { db: {} }, i18n: {} }, permissions: {}, locale: undefined, visibleEntities: {} }, params: {}, searchParams }
  return renderToStaticMarkup((await view(props as never)) as import('react').ReactNode)
}

const STAFF = ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
const people: { name: string; user: object | null; strategy?: string }[] = [
  { name: 'a visitor', user: null },
  { name: 'a student', user: { collection: 'accounts', kind: 'student', _strategy: 'local-jwt' } },
  { name: 'a company', user: { collection: 'accounts', kind: 'company', _strategy: 'local-jwt' } },
  ...STAFF.flatMap((role) => [
    { name: `${role} without 2-step`, user: { collection: 'users', role, _strategy: 'local-jwt' } },
    { name: `${role} with 2-step`, user: { collection: 'users', role, _strategy: 'totp' } },
  ]),
  { name: 'a deactivated admin with 2-step', user: { collection: 'users', role: 'admin', deactivatedAt: '2026-01-01T00:00:00.000Z', _strategy: 'totp' } },
  { name: 'admin with a role of nothing', user: { collection: 'users', role: undefined, _strategy: 'totp' } },
  { name: 'admin whose 2-step is a guess', user: { collection: 'users', role: 'admin', _strategy: 'api-key' } },
]
const COUNTS = ['admin', 'adviser', 'editor', 'sales']
type Person = { collection?: string; role?: string; deactivatedAt?: string; _strategy?: string } | null
const has = (user: Person, roles: string[]): boolean => !!user && user.collection === 'users' && !user.deactivatedAt && roles.includes(user.role ?? '')
const sees = (user: Person, roles: string[]) => has(user, roles) && user!._strategy === 'totp'

// Where a visitor is sent. Next's redirect is an error with the address in it.
const sentTo = async (view: (p: never) => unknown, searchParams?: object) => {
  const { digest } = await render(view, null, searchParams).then(() => ({ digest: 'nowhere' }), (e) => e as { digest: string })
  return /^NEXT_REDIRECT;replace;(.*);307;$/s.exec(digest)?.[1] ?? digest
}

describe('a visitor is sent to the sign-in page', () => {
  it('with the page asked for, and nothing is read', async () => {
    vi.mocked(leadCounts).mockClear()
    vi.mocked(privacyLogOf).mockClear()
    expect(await sentTo(CountsView as never)).toBe('/admin/login?redirect=%2Fadmin%2Fcounts')
    expect(await sentTo(LeadsPrivacyView as never, { a: 'b c', d: ['1', '2'] })).toBe('/admin/login?redirect=%2Fadmin%2Fleads-privacy%3Fa%3Db%2Bc%26d%3D1%26d%3D2')
    expect(leadCounts).not.toHaveBeenCalled()
    expect(privacyLogOf).not.toHaveBeenCalled()
  })
  it('and comes back to this page only, whatever the query says', async () => {
    const hostile = ['https://evil.example', '//evil.example', '/\\evil.example', 'javascript:alert(1)', '#/../login', '/admin/login', '&redirect=//evil.example', 'x;307;', '\r\nLocation: //evil.example', '<script>', '%', '\ud800']
    for (const value of [...hostile, hostile]) {
      for (const key of ['wrong', 'back', 'redirect', 'redirect[]', '&redirect=//evil.example#', '__proto__']) {
        const to = await sentTo(CountsView as never, Object.fromEntries([[key, value]]))
        const about = JSON.stringify([key, value, to])
        expect(to, about).toMatch(/^\/admin\/login\?redirect=[\w.*+%-]+$/) // one parameter, plain letters only
        const back = new URL(askedAtLogin(`https://iec.example${to}`), 'https://iec.example') // as the 2-step page reads it
        expect(back.origin + back.pathname + back.hash, about).toBe('https://iec.example/admin/counts')
        // An older `redirect` is dropped, as Payload does on its own pages.
        expect([...back.searchParams.values()], about).toEqual(key === 'redirect' ? [] : [value].flat().map((v) => v.replace('\ud800', '\ufffd')))
      }
    }
  })
})

describe('the counts view', () => {
  for (const { name, user } of people) {
    if (user) it(`${name}: ${sees(user as Person, COUNTS) ? 'sees the numbers' : 'is told no, and sees no numbers'}`, async () => {
      const html = await render(CountsView as never, user)
      if (sees(user as Person, COUNTS)) {
        expect(html).toContain('Quote requests by status')
        expect(html).toContain('New: 7')
        expect(html).toContain('Partner course: 12 (4 in the last 30 days)')
        for (const words of ['Students: 41', 'Company people: 2', 'Sent: 9', 'Offer received: 0', 'Pillar 5: ']) expect(html).toContain(words)
        expect(html).not.toContain('You do not have access')
      } else {
        expect(html).toContain('You do not have access to this page.')
        expect(html).not.toMatch(/Students: 41|sent: 9|new: 7|Quote requests by status|Pillar 5|Clicks on short links|partner.course: 12/i)
      }
    })
    it(`${name}: ${has(user as Person, COUNTS) ? 'is shown the menu link' : 'is not shown the menu link'}`, () => {
      expect(renderToStaticMarkup(CountsLink({ user } as never)).includes('/admin/counts')).toBe(has(user as Person, COUNTS))
    })
  }
})

describe('the privacy view', () => {
  for (const { name, user } of people) {
    if (user) it(`${name}: ${sees(user as Person, ['admin']) ? 'gets the tool' : 'is told no, and gets no form'}`, async () => {
      const html = await render(LeadsPrivacyView as never, user)
      if (sees(user as Person, ['admin'])) {
        expect(html).toContain('Find')
        expect(html).toContain('<form')
        // Plain and labelled: each box has its own label, and the tick is a real checkbox.
        expect(html).toMatch(/<label for="privacy-email"[^>]*>Email address/)
        expect(html).toMatch(/<input id="privacy-came"[^>]*type="checkbox"/)
        expect(html).toMatch(/<button[^>]*type="submit"[^>]*>Find<\/button>/)
        // The record of requests, newest first, in Irish time.
        for (const words of ['21 Dec 2026, 10:00', 'REQ-014', 'Deleted 2 quote request(s) and 1 sign-up(s) only', 'No account', 'Deleted the account', 'the-account-id', 'Exported as PDF', 'Someone who left']) expect(html, words).toContain(words)
        expect(html).not.toMatch(/Delete everything held/) // the delete step only appears after a find
        expect(html).not.toContain('You do not have access')
      } else {
        expect(html).toContain('You do not have access to this page.')
        expect(html).not.toMatch(/<form|<input|Delete|REQ-01|Ann Admin/)
      }
    })
    it(`${name}: ${has(user as Person, ['admin']) ? 'is shown the menu link' : 'is not shown the menu link'}`, () => {
      expect(renderToStaticMarkup(LeadsPrivacyLink({ user } as never)).includes('/admin/leads-privacy')).toBe(has(user as Person, ['admin']))
    })
  }
})
