import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { htmlOf, studentBrowser } from './accountPages.helpers'
import { fakeMail, settle, waiting } from './accounts.helpers'
import { run } from './a11y.wcag22.helpers'
import { ANSWERS, offering, staffBrowser } from './applications.helpers'
import { linkFor, newCompany } from './companies.helpers'
import { checkScans } from '../src/documents/jobs'
import { scan, upload } from './documents.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// M5 on the pages M10 (company accounts) and M8 (student documents) added: the same WCAG 2.0, 2.1 and 2.2 A and AA rules
// as test/a11y.wcag22.test.tsx, not only axe's defaults. The staff document log is a Payload admin view (Payload's own
// layout around one table), which is not a public page and is not scanned here; the launch pass by hand covers it.
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const problems = async (browser: Browser, paths: string[]) => {
  const bad: string[] = []
  for (const path of paths) for (const v of (await run(await htmlOf(browser, path))).violations) bad.push(`${path}: ${v.id}: ${v.where}`)
  return bad
}

it('the company home, people, settings and invite pages pass the WCAG 2.2 rules, for an admin, a member and a visitor', async () => {
  const mail = fakeMail(payload)
  const sales = await staffBrowser(payload, 'sales')
  const co = await newCompany(payload, mail, sales, { companyName: 'Zażółć Ltd, a company with a very long and awkward name for a layout' })
  const waiting = `/account/company/accept?token=${encodeURIComponent('not-a-token')}`
  // A real invite waiting: the page of its link, for a visitor and for someone already signed in.
  const email = `late-${Date.now()}@test.invalid`
  expect((await co.admin.send('POST', '/company-members/invite', { company: co.company, email, role: 'member' })).status).toBe(200)
  await settle()
  const link = `/account/company/accept?token=${linkFor(mail, email)}`
  const pages = ['/account/company', '/account/company/settings'] // the people page is for a company admin only
  const members = `/account/company/members?company=${co.company}`
  // Pages that are empty or refused would pass axe too: the invite page shows the company, the people page the new invite.
  expect(await htmlOf(new Browser(), link)).toContain('Zażółć Ltd')
  expect(await htmlOf(co.admin, members)).toContain(email)
  expect(await problems(co.admin, [...pages, members, link, waiting, '/account/company/accept'])).toEqual([])
  expect(await problems(co.member, [...pages, link])).toEqual([])
  expect(await problems(new Browser(), [link, waiting, '/account/company/accept'])).toEqual([])
})

it('the student documents page passes the WCAG 2.2 rules, empty and with files in each state', async () => {
  const s = await studentBrowser(payload)
  expect(await problems(s, ['/account/documents'])).toEqual([])
  const { id } = await s.post('/applications/start', { offering: await offering(payload) })
  await s.post(`/applications/${id}/answers`, { answers: ANSWERS })
  await s.post(`/applications/${id}/send`, {})
  const clean = await upload(s, id, 'enrolment_proof', 'Offer letter, with a long name: 2027 (final).pdf')
  scan(clean.key)
  await checkScans(payload)
  await upload(s, id, 'cv', 'My CV.pdf') // still being checked
  const page = await htmlOf(s, '/account/documents')
  expect(page, 'the page shows the files, or the test checks nothing').toContain('Offer letter')
  expect(await problems(s, ['/account/documents', `/account/applications/${id}`])).toEqual([])
})
