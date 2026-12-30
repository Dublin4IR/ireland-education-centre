import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// The view skips Payload's access rules and asks for itself, so it is rendered here for every kind of person. The page shell
// and Payload's components need a browser build, so they are passthrough stubs.
vi.mock('@payloadcms/next/templates', () => ({ DefaultTemplate: ({ children }: { children: unknown }) => children }))
vi.mock('@payloadcms/ui', () => ({ Gutter: ({ children }: { children: unknown }) => children }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))

const { StoppedRunsView, StoppedRunsLink } = await import('../src/components/StoppedRunsView')

const rows = [
  { id: '7', job: 'delete-old-papers', at: '2027-01-10T03:11:00.000Z', counts: { papers: { found: 70, limit: 50.4, rows: 504 } }, total: 70, confirmed_at: null, confirmed_by: null },
  { id: '5', job: 'delete-old-leads', at: '2027-01-02T03:00:00.000Z', counts: { quoteRequests: { found: 90, limit: 50, rows: 90 } }, total: 90, confirmed_at: '2027-01-02T09:30:00.000Z', confirmed_by: '<b>Ann</b>' },
]
const execute = vi.fn(async () => ({ rows }))
const render = async (user: object | null) => {
  const props = { initPageResult: { req: { user, payload: { db: { drizzle: { execute } } }, i18n: {} }, permissions: {}, locale: undefined, visibleEntities: {} }, params: {}, searchParams: {} }
  return renderToStaticMarkup((await StoppedRunsView(props as never)) as import('react').ReactNode)
}
const admin = { collection: 'users', role: 'admin', _strategy: 'totp' }

const OTHERS: [string, object | null][] = [
  ['a student', { collection: 'accounts', kind: 'student', _strategy: 'local-jwt' }],
  ['a company', { collection: 'accounts', kind: 'company', _strategy: 'local-jwt' }],
  ['admin without 2-step', { ...admin, _strategy: 'local-jwt' }],
  ['a deactivated admin', { ...admin, deactivatedAt: '2026-01-01T00:00:00.000Z' }],
  ...['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'].map((role): [string, object] => [role, { ...admin, role }]),
]
describe('the stopped clean-ups page', () => {
  it('a visitor: is sent to the sign-in page with the page asked for, and nothing is read', async () => {
    execute.mockClear()
    await expect(render(null)).rejects.toMatchObject({ digest: 'NEXT_REDIRECT;replace;/admin/login?redirect=%2Fadmin%2Fstopped-runs;307;' })
    expect(execute).not.toHaveBeenCalled()
    expect(renderToStaticMarkup(StoppedRunsLink({ user: null }))).toBe('')
  })
  for (const [name, user] of OTHERS) {
    it(`${name}: is told no, and nothing is read`, async () => {
      execute.mockClear()
      const html = await render(user)
      expect(html).toContain('You do not have access to this page.')
      expect(html).not.toMatch(/<form|70|Old application/)
      expect(execute).not.toHaveBeenCalled()
      if ((user as { role?: string } | null)?.role !== 'admin') expect(renderToStaticMarkup(StoppedRunsLink({ user: user as never }))).toBe('')
    })
  }

  it('Admin with 2-step sees the job, when, the counts and the limit, one labelled box, and who allowed the earlier one', async () => {
    const html = await render(admin)
    expect(html).toContain('Old application papers clean-up')
    expect(html).toContain('10 Jan 2027')
    expect(html).toContain('70 due, out of 504 (the limit is 50)')
    expect(html).toMatch(/<label for="number-7">Type <strong>70<\/strong> to allow it<\/label>/)
    expect(html).toMatch(/<input id="number-7"[^>]*required/)
    expect(html.match(/<form/g)).toHaveLength(1) // an allowed run has no form
    expect(html).toContain('aria-label="Allow this run once: Old application papers clean-up"')
    expect(html).toContain('Old leads clean-up, 90: allowed by &lt;b&gt;Ann&lt;/b&gt;')
    expect(renderToStaticMarkup(StoppedRunsLink({ user: admin }))).toContain('/admin/stopped-runs')
  })

  it('says so when nothing waits', async () => {
    execute.mockResolvedValueOnce({ rows: [] })
    expect(await render(admin)).toContain('No clean-up is waiting.')
  })
})
