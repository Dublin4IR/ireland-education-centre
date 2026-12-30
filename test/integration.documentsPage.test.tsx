import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ask, htmlOf, openWindow, studentBrowser } from './accountPages.helpers'
import { ANSWERS, offering } from './applications.helpers'
import { waiting } from './accounts.helpers'
import { scan, upload } from './documents.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { KindCell, KindNote } from '../src/components/EnglishTest'
import { checkScans } from '../src/documents/jobs'
import { MAX_FILES } from '../src/documents/limits'
import { seen as storage } from './fakeS3'
import { text } from '../src/app/(frontend)/account/_lib/text'
import { translate, wordsAt } from './typedText.helpers'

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

describe('the upload form in a window', () => {
  let w: Awaited<ReturnType<typeof openWindow>>
  beforeAll(async () => {
    w = await openWindow()
    vi.stubGlobal('File', w.window.File)
  })
  afterAll(() => w.close())
  const asks = () => {
    const event = new w.window.Event('beforeunload', { cancelable: true })
    w.window.dispatchEvent(event)
    return event.defaultPrevented
  }
  const FORM = 'form:has([name="docType"])'
  const choose = (application: string, name = 'My CV.pdf', type = 'application/pdf') => {
    w.fill({ application, docType: 'cv' }, FORM)
    const box = w.$<HTMLInputElement>('[name="file"]')
    const list = new w.window.DataTransfer()
    list.items.add(new w.window.File(['%PDF-1.4'], name, { type }) as never)
    box.files = list.files as never
    box.dispatchEvent(new w.window.Event('change', { bubbles: true }) as never)
  }
  const start = async (s: Awaited<ReturnType<typeof studentBrowser>>) => (await s.post('/applications/start', { offering: await offering(payload) })).id
  const fill = (application: string, student: string, n: number) =>
    payload.db.pool.query(
      `INSERT INTO student_documents (application_id, student_id, doc_type, scan_status, filename, prefix, _objectkey, mime_type, filesize, original_name)
       SELECT $1, $2, 'cv', 'clean', gen_random_uuid() || '.pdf', 'docs', gen_random_uuid(), 'application/pdf', 10, 'full.pdf' FROM generate_series(1, $3)`,
      [application, student, n],
    )

  it('asks before leaving with a file chosen, not without one, and not once it was refused for good', async () => {
    const s = await studentBrowser(payload)
    const [full, free] = [await start(s), await start(s)]
    await fill(full, s.id, MAX_FILES)
    await w.open(s, '/account/documents')
    expect(asks()).toBe(false)
    choose(full)
    expect(asks()).toBe(true)
    storage.length = 0
    w.press(t.button)
    expect(asks()).toBe(true) // on its way
    await w.says(/Delete one first/)
    expect(w.sent).toEqual(['POST /storage-s3-generate-signed-url'])
    expect(storage).toEqual([])
    expect(asks()).toBe(false)
    choose(free) // another try
    expect(asks()).toBe(true)
    w.answerWith(async () => new Response('{}', { status: 500 })) // may work later: the file is still wanted
    w.press(t.button)
    await w.says(text.form.failed)
    expect(asks()).toBe(true)
  })

  it('what was chosen stays when the page is read again after a scan', async () => {
    const s = await studentBrowser(payload)
    const application = await start(s)
    await fill(application, s.id, 1) // by hand: the window's `fetch` reaches our own API only
    await payload.db.pool.query(`UPDATE student_documents SET scan_status = 'pending' WHERE application_id = $1`, [application])
    await w.open(s, '/account/documents')
    choose(application)
    const box = w.$<HTMLInputElement>('[name="file"]')
    w.$('[name="docType"]').focus()
    await payload.db.pool.query(`UPDATE student_documents SET scan_status = 'clean' WHERE application_id = $1`, [application])
    await w.redraw('/account/documents')
    await w.says(`full.pdf: ${t.ready}`)
    expect(w.$('[name="file"]')).toBe(box)
    expect(box.files).toHaveLength(1)
    expect(w.$<HTMLSelectElement>(`${FORM} [name="application"]`).value).toBe(application)
    expect(w.window.document.activeElement).toBe(w.$('[name="docType"]'))
  })

  it.each(['wrap', 'replace'] as const)('F1: a translated page (%s) shows the result, and keeps the chosen file', async (how) => {
    const s = await studentBrowser(payload)
    const application = await start(s)
    await fill(application, s.id, 1)
    const set = (state: string) => payload.db.pool.query(`UPDATE student_documents SET scan_status = $2 WHERE application_id = $1`, [application, state])
    await set('pending')
    await w.open(s, '/account/documents')
    choose(application)
    const box = w.$<HTMLInputElement>('[name="file"]')
    for (const [state, shows] of [['clean', `full.pdf: ${t.ready}`], ['pending', t.pending], ['infected', t.infected]]) {
      translate(w.window.document as never, how)
      await set(state)
      await w.redraw('/account/documents')
      await w.says(shows)
      if (state !== 'pending') expect(w.text()).not.toContain(t.pending)
      expect(w.$('[name="file"]')).toBe(box)
      expect(box.files).toHaveLength(1)
    }
    // The name of the test, written and taken out in another tab.
    await payload.db.pool.query(`UPDATE student_documents SET doc_type = 'english_test' WHERE application_id = $1`, [application])
    for (const [answers, shows] of [[{}, t.whichTest], [{ englishTestName: 'TOEFL iBT' }, t.ets], [{ englishTestName: 'ETAPP' }, '(ETAPP)'], [{}, t.whichTest]] as const) {
      translate(w.window.document as never, how)
      await payload.db.pool.query('UPDATE applications SET answers = $2 WHERE id = $1', [application, answers])
      await w.redraw('/account/documents')
      await w.says(shows)
      expect(w.text()).not.toContain(shows === '(ETAPP)' ? 'TOEFL' : 'ETAPP')
    }
  })

  it('F5: a photo and a Word file are refused, and the way to a PDF is said for both phones', async () => {
    const s = await studentBrowser(payload)
    const application = await start(s)
    await w.open(s, '/account/documents')
    for (const [name, type] of [['IMG_1.HEIC', 'image/heic'], ['CV.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document']]) {
      choose(application, name, type)
      w.press(t.button)
      await vi.waitFor(() => expect(wordsAt(w.$<HTMLInputElement>('[name="file"]'))).toMatch(/iPhone.*Export.*PDF.*Android.*Drive.*\.pdf.*Word.*PDF.*not a PDF/))
      expect(w.sent).toEqual([])
      choose(application) // another file: the reason is for the next press
      await w.open(s, '/account/documents')
    }
  })
})

it('other words after an hour without an answer; the intake in the list and the box; one sentence for a file that did not open', async () => {
  const s = await studentBrowser(payload)
  const id = (await s.post('/applications/start', { offering: await offering(payload, { intakeMonth: 9, intakeYear: 2061 }) })).id
  const file = await upload(s, id, 'cv', 'Slow.pdf')
  expect(await htmlOf(s, '/account/documents')).toContain(escaped(t.pending))
  await payload.db.pool.query(`UPDATE student_documents SET created_at = now() - interval '61 minutes' WHERE id = $1`, [file.id])
  const html = await htmlOf(s, '/account/documents')
  expect(html).toContain(escaped(t.late))
  expect(html).not.toContain(escaped(t.pending))
  expect(html.match(/September 2061/g)).toHaveLength(2)
  // A box of the browser cuts what is too long, so the intake comes first there.
  const [{ course_title: course, partner_name: college }] = (await payload.db.pool.query('SELECT course_title, partner_name FROM applications WHERE id = $1', [id])).rows
  expect(html).toContain(`<option value="${id}">September 2061: ${escaped(`${course}, ${college}`)}</option>`)
  expect(html).toContain(escaped(`${course}, ${college}, September 2061`))
  expect(html).not.toContain(escaped(text.done['file-not-open']))
  expect(await htmlOf(s, '/account/documents?done=file-not-open')).toContain(escaped(text.done['file-not-open']))
  expect(await htmlOf(s, '/account/documents?done=booked')).not.toContain(text.done.booked)
})

it('F4: the name of the English test stands at its kind, for the student and for staff; without one, where to write it', async () => {
  const s = await studentBrowser(payload)
  const id = (await s.post('/applications/start', { offering: await offering(payload) })).id
  const file = await upload(s, id, 'english_test', 'Result.pdf')
  const cv = await upload(s, id, 'cv', 'CV.pdf')
  const page = () => htmlOf(s, '/account/documents')
  const staff = async (user: object) => renderToStaticMarkup(await KindNote({ id: file.id, req: { payload, user } } as never))
  const field = { options: [{ value: 'english_test', label: 'English test' }, { value: 'cv', label: 'Cv' }] }
  const cell = async (row: string, cellData: string) => renderToStaticMarkup(await KindCell({ cellData, field, payload, rowData: { id: row } } as never))
  const adviser = { id: s.id, collection: 'users', role: 'adviser', _strategy: 'totp' }

  expect(await page()).toContain(`<a href="/account/applications/${id}">${t.whichTest}</a>`)
  expect(await cell(file.id, 'english_test')).toContain('not named')
  for (const [typed, shown] of [['ielts  academic', 'IELTS Academic'], ['TOEFL iBT', 'TOEFL iBT® test'], ['My <b>own</b> test', 'My <b>own</b> test']]) {
    await s.post(`/applications/${id}/answers`, { answers: { englishTest: 'taken', englishTestName: typed } })
    const words = escaped(`English test result (${shown})`)
    const html = await page()
    expect(html).toContain(words)
    expect(html).not.toContain(t.whichTest)
    expect(html.includes(t.ets)).toBe(shown.startsWith('TOEFL'))
    expect(await cell(file.id, 'english_test')).toBe(words)
    expect(await staff(adviser)).toContain(words)
  }
  expect(await cell(cv.id, 'cv')).toBe('Cv')
  for (const user of [null, { ...adviser, role: 'editor' }, { ...adviser, role: 'sales' }, { ...adviser, _strategy: 'local-jwt' }, { id: s.id, collection: 'accounts', kind: 'student' }]) {
    expect(await staff(user as never), JSON.stringify(user)).toBe('')
  }
})
