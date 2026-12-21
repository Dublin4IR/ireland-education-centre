import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// The admin views skip Payload's access rules and ask for themselves, so each is rendered here for every kind of person.
// The page shell and Payload's components need a browser build, so they are passthrough stubs; the check is on what
// the view puts inside.
vi.mock('@payloadcms/next/templates', () => ({ DefaultTemplate: ({ children }: { children: unknown }) => children }))
vi.mock('@payloadcms/ui', () => ({ Gutter: ({ children }: { children: unknown }) => children }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('../src/leads/data', async (original) => ({
  ...(await original<object>()),
  privacyLogOf: async () => [
    { id: '3', at: '2026-12-21T10:00:00.000Z', by: 'Ann Admin', action: 'delete', format: null, account_id: null, counts: { quoteRequests: 2, signups: 1 }, reference: 'REQ-014' },
    { id: '2', at: '2026-12-21T09:00:00.000Z', by: 'Ann Admin', action: 'delete', format: null, account_id: 'the-account-id', counts: null, reference: 'REQ-013' },
    { id: '1', at: '2026-12-21T08:00:00.000Z', by: null, action: 'export', format: 'pdf', account_id: 'the-account-id', counts: null, reference: 'REQ-013' },
  ],
  leadCounts: async () => ({ quotesByStatus: { new: 7, contacted: 0, won: 0, lost: 0 }, signupsByPillar: { '5': { total: 3, confirmed: 1 } }, clicksByKind: { partner_course: { total: 12, last30Days: 4 } } }),
}))

const { CountsView, CountsLink } = await import('../src/components/CountsView')
const { LeadsPrivacyView, LeadsPrivacyLink } = await import('../src/components/LeadsPrivacyView')

const render = async (view: (p: never) => unknown, user: object | null) => {
  const props = { initPageResult: { req: { user, payload: { db: {} }, i18n: {} }, permissions: {}, locale: undefined, visibleEntities: {} }, params: {}, searchParams: {} }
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

describe('the counts view', () => {
  for (const { name, user } of people) {
    it(`${name}: ${sees(user as Person, COUNTS) ? 'sees the numbers' : 'is told no, and sees no numbers'}`, async () => {
      const html = await render(CountsView as never, user)
      if (sees(user as Person, COUNTS)) {
        expect(html).toContain('Quote requests by status')
        expect(html).toContain('new: 7')
        expect(html).toContain('partner_course: 12 (4 in the last 30 days)')
        expect(html).not.toContain('You do not have access')
      } else {
        expect(html).toContain('You do not have access to this page.')
        expect(html).not.toMatch(/new: 7|Quote requests by status|List 5|Clicks on short links|partner_course: 12/)
      }
    })
    it(`${name}: ${has(user as Person, COUNTS) ? 'is shown the menu link' : 'is not shown the menu link'}`, () => {
      expect(renderToStaticMarkup(CountsLink({ user } as never)).includes('/admin/counts')).toBe(has(user as Person, COUNTS))
    })
  }
})

describe('the privacy view', () => {
  for (const { name, user } of people) {
    it(`${name}: ${sees(user as Person, ['admin']) ? 'gets the tool' : 'is told no, and gets no form'}`, async () => {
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
