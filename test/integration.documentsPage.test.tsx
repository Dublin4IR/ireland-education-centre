import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { ask, htmlOf, studentBrowser } from './accountPages.helpers'
import { ANSWERS, offering } from './applications.helpers'
import { waiting } from './accounts.helpers'
import { scan, upload } from './documents.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { checkScans } from '../src/documents/jobs'
import { text } from '../src/app/(frontend)/account/_lib/text'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())
const t = text.documents
const escaped = (s: string) => s.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')

it('the documents page lists only the own files, each with what can be done with it', async () => {
  const s = await studentBrowser(payload)
  const other = await studentBrowser(payload)
  expect(await htmlOf(s, '/account/documents')).toContain(escaped(t.noOpen)) // no application yet, so no form

  const draft = (await s.post('/applications/start', { offering: await offering(payload) })).id
  const sent = (await s.post('/applications/start', { offering: await offering(payload) })).id
  await s.post(`/applications/${sent}/answers`, { answers: ANSWERS })
  await s.post(`/applications/${sent}/send`, {})
  const opens = await upload(s, sent, 'english_test', 'Test result.pdf')
  const bad = await upload(s, sent, 'cv', 'Old CV.pdf')
  const waits = await upload(s, sent, 'reference', 'Reference <b>bold</b>.pdf')
  const loose = await upload(s, draft, 'personal_statement', 'Statement.pdf')
  scan(opens.key)
  scan(bad.key, 'THREATS_FOUND')
  await checkScans(payload)
  await upload(other, (await other.post('/applications/start', { offering: await offering(payload) })).id, 'cv', 'NOT-MINE.pdf')

  const html = await htmlOf(s, '/account/documents')
  expect(html).not.toContain('NOT-MINE')
  expect(html).toContain(`href="/api/student-documents/file/${opens.filename}"`)
  expect(html).toContain(`aria-label="${t.open}: Test result.pdf"`)
  expect(html).toContain(escaped(t.infected))
  expect(html).toContain(escaped(t.pending))
  expect(html).toContain('Reference &lt;b&gt;bold&lt;/b&gt;.pdf') // shown as text
  for (const f of [waits, loose]) expect(html.includes(`/api/student-documents/file/${f.filename}`), f.filename).toBe(false)
  // Delete: the infected one and the one of the unsent application; the files of the sent one stay.
  const deletes = [...html.matchAll(/<li>.*?<\/li>/gs)].filter(([li]) => li.includes(`>${t.remove}<`)).map(([li]) => li)
  expect(deletes.map((li) => ['Old CV', 'Statement', 'Test result', 'Reference'].find((n) => li.includes(n)))).toEqual(expect.arrayContaining(['Old CV', 'Statement']))
  expect(deletes).toHaveLength(2)
  expect(html).toMatch(/<select[^>]*name="docType"/) // the upload form, for open applications
  expect(html).toMatch(/<input accept="application\/pdf,.pdf"[^>]*type="file"/)
})

it('signed out goes to sign in; staff and companies see no list', async () => {
  expect(await ask(new Browser(), '/account/documents')).toMatchObject({ status: 307, redirect: expect.stringContaining('/account/sign-in') })
  const company = await studentBrowser(payload, { kind: 'company' })
  const seen = await ask(company, '/account/documents')
  expect(seen.status).not.toBe(200)
})
