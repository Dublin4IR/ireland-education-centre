import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { htmlOf, openPages, openWindow, studentBrowser, studentPages } from './accountPages.helpers'
import { a11yProblems } from './a11y'
import { ANSWERS, offering, staffBrowser } from './applications.helpers'
import { publish } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { newSlot } from './portal.helpers'
import { waiting } from './accounts.helpers'
import { scan, upload } from './documents.helpers'
import { checkScans } from '../src/documents/jobs'
import AccountError from '../src/app/(frontend)/account/error'
import AccountLayout from '../src/app/(frontend)/account/layout'
import NotFound from '../src/app/(frontend)/account/not-found'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

// Contrast is left to the design, and <title> is set by Next (test/a11y.ts).
it('every page for signing in passes, with and without a token', async () => {
  const visitor = new Browser()
  for (const path of [...openPages, ...openPages.map((p) => `${p}?token=abc&done=signed-out`)]) expect(await a11yProblems(await htmlOf(visitor, path)), path).toEqual([])
})

it('every student page passes, empty and full', async () => {
  const s = await studentBrowser(payload)
  const adviser = await staffBrowser(payload, 'adviser')
  for (const path of studentPages) expect(await a11yProblems(await htmlOf(s, path)), `${path}, empty`).toEqual([])

  const intake = await publish(payload, 'offerings', { intakeYear: 2029 })
  const { id: draft } = await s.post('/applications/start', { offering: intake.id })
  const { id: sent } = await s.post('/applications/start', { offering: await offering(payload) })
  await s.post(`/applications/${sent}/answers`, { answers: ANSWERS })
  await s.post(`/applications/${sent}/send`, {})
  await s.post('/saved-items/save', { course: intake.course })
  await s.post('/saved-items/save', { scholarship: (await publish(payload, 'scholarships')).id })
  await s.post('/messages/send', { body: 'Hello' })
  await adviser.send('POST', '/messages/reply', { student: s.id, body: 'Hello to you' })
  await newSlot(payload, adviser.id, `now() + interval '${20_000 + Math.floor(Math.random() * 10_000)} hours'`)
  const clean = await upload(s, sent, 'enrolment_proof', 'Offer letter.pdf')
  scan(clean.key)
  await checkScans(payload)
  await upload(s, draft, 'cv', 'My CV.pdf') // still being checked, and can be deleted
  const other = await publish(payload, 'courses')
  const full = [
    ...studentPages, `/account/applications/${draft}?done=started`, `/account/applications/${sent}?done=sent`,
    `/account/applications/new?course=${intake.course}`, `/account/saved?course=${other.id}`,
  ]
  for (const path of full) expect(await a11yProblems(await htmlOf(s, path)), path).toEqual([])
  await newSlot(payload, adviser.id, `now() + interval '${40_000 + Math.floor(Math.random() * 10_000)} hours'`, s.id)
  expect(await a11yProblems(await htmlOf(s, '/account/consultations'))).toEqual([])
})

it('a form with errors, and what comes in its place, pass', async () => {
  const w = await openWindow()
  const now = () => a11yProblems(`<!DOCTYPE html><html lang="en">${w.window.document.body.outerHTML}</html>`)
  try {
    await w.open(new Browser(), '/account/sign-in')
    w.fill({ email: 'a@test.invalid', password: 'x' })
    w.answerWith(async () => Response.json({ errors: [{ message: 'x', data: { errors: [{ path: 'email', message: 'Wrong.' }, { path: 'password', message: 'Wrong.' }] } }] }, { status: 400 }))
    w.press('Sign in')
    await w.says('Wrong.')
    const [errors, title] = [await now(), w.text()]
    expect(errors).toEqual([])
    expect(title).toContain('After 20 wrong tries')
    await w.open(new Browser(), '/account/forgot-password')
    w.fill({ email: 'a@test.invalid' })
    w.answerWith(async () => Response.json({ message: 'ok' }))
    w.press('Send the link')
    await w.says('Please check your inbox')
    expect(await now()).toEqual([])
  } finally {
    await w.close()
  }
})

it('the not found and error pages pass', async () => {
  for (const view of [<NotFound key="n" />, <AccountError key="e" error={new Error('x')} retry={() => undefined} />]) {
    expect(await a11yProblems(`<!DOCTYPE html><html lang="en"><body>${renderToStaticMarkup(await new Browser().visit(() => AccountLayout({ children: view })))}</body></html>`)).toEqual([])
  }
})
