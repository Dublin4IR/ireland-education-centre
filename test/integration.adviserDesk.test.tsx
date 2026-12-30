import type { Payload, Where } from 'payload'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fakeMail, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { asUser, staffHtml } from './birthDate.helpers'
import { removeDoc, upload } from './documents.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { newSlot } from './portal.helpers'
import { deletePerson } from '../src/accounts/deletePerson'
import { ConsultationsView } from '../src/components/ConsultationsView'
import { MessagesView } from '../src/components/MessagesView'
import { irishTime } from '../src/consultations/rules'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: vi.fn() }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('@payloadcms/ui', async () => (await import('./birthDate.helpers')).panel)

// One Adviser's working day: from an application to the student, their files and their times, and names typed as they sound.
let payload: Payload
let adviser: Awaited<ReturnType<typeof staffBrowser>>
let admin: typeof adviser
beforeAll(async () => {
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
  adviser = await staffBrowser(payload, 'adviser')
  admin = await staffBrowser(payload, 'admin')
})
afterAll(async () => {
  await payload.db.pool.query('DELETE FROM consultation_slots WHERE adviser_id = ANY($1)', [[adviser.id, admin.id]])
  await payload.destroy()
})
const files = import.meta.glob<Record<string, (props: object) => Promise<ReactNode>>>('../src/components/*.tsx')
const component = async (name: string, props: object) => renderToStaticMarkup(await (await files[`../src/components/${name}.tsx`]())[name](props)).replaceAll('<!-- -->', '')
const fileHtml = (id: unknown, user: object | null) => component('StudentFile', { id, req: { payload, user } })

describe('names without accents (A3)', () => {
  const NAMES = ['Zoë Müller', 'José Peña', 'Seán Ó Briain', 'Karl Strauß', 'Søren Sørensen', 'Lech Wałęsa', 'Adam Muller', 'রহিম উদ্দিন', '王小明', 'مُحَمَّد علي']
  const tag = `T${crypto.randomUUID().slice(0, 6)}`
  let user: object
  beforeAll(async () => {
    user = await asUser(payload, adviser.id)
    for (const name of NAMES) {
      const s = await applicant(payload, { name: `${name} ${tag}` })
      await upload(s, await s.start(), 'cv', `${tag}.pdf`)
    }
  }, 60_000)
  const find = async (collection: 'applications' | 'student-documents', where: Where) =>
    (await payload.find({ collection, where, overrideAccess: false, user: user as never, depth: 0, pagination: false })).docs as unknown as { label?: string; studentName: string }[]
  const names = (docs: { studentName: string }[]) => docs.map((d) => d.studentName.replace(` ${tag}`, '')).sort()
  // As Payload's list asks for what is typed into its search box.
  const list = (typed: string): Where => ({ or: ['studentName', 'studentEmail', 'courseTitle', 'partnerName'].map((field) => ({ [field]: { like: typed } })) })
  const TWO = ['Adam Muller', 'Zoë Müller']
  const CASES: [string, string[]][] = [
    ['Muller', TWO], ['Müller', TWO], ['MULLER', TWO], ['Mu\u0308ller', TWO], ['Jose', ['José Peña']], ['jose pena', ['José Peña']],
    ['Sean', ['Seán Ó Briain']], ['O Briain', ['Seán Ó Briain']], ['Ó Briain', ['Seán Ó Briain']], ['Strauss', ['Karl Strauß']], ['Strauß', ['Karl Strauß']],
    ['Sorensen', ['Søren Sørensen']], ['Walesa', ['Lech Wałęsa']], ['Wałęsa', ['Lech Wałęsa']],
    ['রহিম', ['রহিম উদ্দিন']], ['রহম', []], ['小明', ['王小明']], ['مُحَمَّد', ['مُحَمَّد علي']], ['محمد', []],
  ]
  it.each(CASES)('%s finds the right students in the list, in a choice box and in the list of files', async (typed, expected) => {
    expect(names(await find('applications', { and: [{ studentName: { like: tag } }, list(typed)] }))).toEqual(expected)
    expect(names(await find('applications', { and: [{ label: { like: `${typed} ${tag}` } }] }))).toEqual(expected)
    expect(names(await find('student-documents', { and: [{ originalName: { like: tag } }, { or: [{ originalName: { like: typed } }, { studentName: { like: typed } }] }] }))).toEqual(expected)
  })
  it('what the choice box shows holds the typed words, or the browser would throw it away', async () => {
    const [found] = await find('applications', { label: { like: `Muller Zoe ${tag}` } })
    expect(found.label).toContain(`Zoë Müller ${tag}, `)
    expect(found.label).toContain(`(found by "Muller Zoe ${tag}")`)
    expect((await find('applications', { label: { like: `Müller ${tag}` } })).map((d) => d.label!.includes('found by')).sort()).toEqual([false, true]) // only where it is needed
    expect((await find('applications', { studentName: { like: tag } })).some((d) => d.label!.includes('found by'))).toBe(false)
  })
  it('a student still finds only their own, and the list of files gives a student no such field', async () => {
    const s = await applicant(payload, { name: `Zoë Müller ${tag}x` })
    await upload(s, await s.start())
    const { json, text } = await s.get('/applications?where[label][like]=Muller')
    expect(json.docs.length).toBeLessThanOrEqual(1)
    expect(text).not.toContain(`${tag},`)
    expect((await s.get('/student-documents')).json.docs[0].studentName).toBeUndefined()
  })
})

describe('from an application to its student (A1, A5, A7)', () => {
  const LINKS = /collections\/(messages|student-documents|consultation-slots)/
  it('a sent one leads to the messages, the files and the consultations, also when nobody ever wrote', async () => {
    const s = await applicant(payload, { name: '<b>Ann</b>' })
    const id = await s.sent()
    for (const who of [adviser, admin]) {
      const html = await staffHtml(payload, await asUser(payload, who.id), id)
      expect(html).toContain(`href="/admin/collections/messages?student=${s.id}">Message this student<`)
      expect(html).toMatch(new RegExp(`/admin/collections/student-documents\\?[^"]*${id}"`))
      expect(html).toContain(`href="/admin/collections/consultation-slots?student=${s.id}"`)
    }
    const thread = renderToStaticMarkup(await MessagesView({ payload, user: await asUser(payload, adviser.id), searchParams: { student: s.id } } as never))
    expect(thread).toContain('&lt;b&gt;Ann&lt;/b&gt;')
    expect((await adviser.send('POST', '/messages/reply', { student: s.id, as: adviser.id, body: 'Hello from IEC' })).status).toBe(200)
    expect((await s.get('/messages/mine')).text).toContain('Hello from IEC')
  })
  it('nothing leads anywhere once the account is deleted, and nobody else gets the links', async () => {
    const s = await applicant(payload)
    const id = await s.sent()
    for (const role of ['sales', 'editor'] as const) expect(await staffHtml(payload, await asUser(payload, (await newStaff(payload, role)).id), id), role).not.toMatch(LINKS)
    expect(await staffHtml(payload, await asUser(payload, admin.id, false), id)).not.toMatch(LINKS)
    expect(await staffHtml(payload, null, id)).not.toMatch(LINKS)
    await deletePerson(payload, s.id)
    expect(await staffHtml(payload, await asUser(payload, admin.id), id)).not.toMatch(LINKS)
  })
  it('one that was not sent says when the date of birth comes, and does not hold the date', async () => {
    const s = await applicant(payload, { dateOfBirth: '1987-04-03T00:00:00.000Z' })
    const id = await s.start()
    const WORDS = 'The date of birth shows here once the student has sent the application.'
    for (const who of [adviser, admin]) {
      const html = await staffHtml(payload, await asUser(payload, who.id), id)
      expect(html).toContain(WORDS)
      expect(html).not.toMatch(/1987|3 April/)
    }
    expect(await staffHtml(payload, await asUser(payload, adviser.id, false), id)).not.toContain(WORDS)
  })
})

describe('the page of a file (A2, A5)', () => {
  it('names the student and who uploaded it, and only an Adviser or Admin with 2-step can delete it', async () => {
    const s = await applicant(payload, { name: 'Ann <i>File</i>' })
    const { id } = await upload(admin, await s.sent(), 'cv', 'Offer <b>.pdf')
    for (const who of [adviser, admin]) {
      const html = await fileHtml(id, await asUser(payload, who.id))
      for (const words of ['Ann &lt;i&gt;File&lt;/i&gt;', s.email, 'Delete this file', 'Uploaded by']) expect(html).toContain(words)
    }
    const refused: [string, Browser, object | null][] = [['a visitor', new Browser(), null]]
    for (const role of ['sales', 'editor'] as const) {
      const one = await staffBrowser(payload, role)
      refused.push([role, one, await asUser(payload, one.id)])
    }
    const half = await newStaff(payload, 'admin')
    const browser = new Browser()
    await browser.login(half.email)
    refused.push(['an Admin without 2-step', browser, await asUser(payload, half.id, false)])
    for (const [who, one, user] of refused) {
      expect(await fileHtml(id, user), who).toBe('')
      expect([401, 403], who).toContain((await removeDoc(one, id)).status)
    }
    const count = async (text: string, value = id) => (await payload.db.pool.query(text, [value])).rowCount
    expect(await count('SELECT 1 FROM student_documents WHERE id = $1')).toBe(1)
    expect((await removeDoc(adviser, id)).status).toBe(200)
    expect(await count('SELECT 1 FROM student_documents WHERE id = $1')).toBe(0)
    expect(await count('SELECT 1 FROM document_access_log WHERE document_id = $1')).toBeGreaterThan(0)
    expect(await count('SELECT 1 FROM messages WHERE student_id = $1', s.id)).toBe(0) // the Adviser writes, not the site
    expect((await removeDoc(adviser, id)).status).toBe(404)
    for (const odd of [id, undefined, 'x', "1' OR '1'='1"]) expect(await fileHtml(odd, await asUser(payload, admin.id))).toBe('')
  })
  it('after it, the list says so and leads to the student', async () => {
    const student = crypto.randomUUID()
    const html = await component('FileNotOpen', { searchParams: { file: 'deleted', student } })
    expect(html).toContain('The file was deleted')
    expect(html).toContain(`href="/admin/collections/messages?student=${student}"`)
    expect(await component('FileNotOpen', { searchParams: { file: 'deleted', student: '"><script>' } })).not.toContain('script')
  })
})

describe('consultations (A5, C2, C4)', () => {
  const page = async (search: object = {}) => renderToStaticMarkup(await ConsultationsView({ payload, user: await asUser(payload, admin.id), searchParams: search } as never))
  it('with a student chosen only their bookings stand under "Booked"', async () => {
    const [ann, ben] = [await applicant(payload), await applicant(payload)]
    await newSlot(payload, adviser.id, `now() + interval '3 days'`, ann.id)
    await newSlot(payload, adviser.id, `now() + interval '4 days'`, ben.id)
    expect(await page()).toContain(ben.email)
    const html = await page({ student: ann.id })
    expect(html).toContain(ann.email)
    expect(html).not.toContain(ben.email)
  })
  it('each result names the time and the student', async () => {
    const s = await applicant(payload, { name: 'Ann Example' })
    const at = (n: number) => `date_trunc('hour', now()) + interval '${n} days'`
    const said = async (path: string, body: object) => ((await admin.send('POST', `/consultation-slots/${path}`, body)).body as { message: string }).message
    const time = async (slot: string) => irishTime((await payload.db.pool.query('SELECT starts_at FROM consultation_slots WHERE id = $1', [slot])).rows[0].starts_at)
    const [a, b, c] = [await newSlot(payload, admin.id, at(5)), await newSlot(payload, admin.id, at(6)), await newSlot(payload, admin.id, at(7))]
    const booked = await said('book-for', { slot: a, email: s.email })
    const cancelled = await said('cancel-for', { slot: a, student: s.id })
    await said('book-for', { slot: b, student: s.id })
    const changed = await said('reassign', { slot: b, adviser: adviser.id, meetLink: 'https://meet.google.com/qwe-rtyu-iop' })
    const withdrawn = await said('withdraw', { slot: b })
    const free = await said('withdraw', { slot: c })
    for (const [words, slot] of [[booked, a], [cancelled, a], [changed, b], [withdrawn, b]]) {
      expect(words).toContain('Ann Example')
      expect(words).toContain(await time(slot))
    }
    expect(free).toContain(await time(c))
    expect(free).not.toContain('Ann')
  })
  it('a link that is no room is refused with words that say how to get the right one', async () => {
    for (const meetLink of ['https://meet.google.com/new', 'https://meet.google.com/landing', 'https://meet.google.com/lookup/team']) {
      const { status, body } = await adviser.send('POST', '/consultation-slots/open', { date: '2036-05-05', start: '10:00', end: '10:30', meetLink })
      expect([meetLink, status]).toEqual([meetLink, 400])
      expect(JSON.stringify(body)).toMatch(/New meeting/)
    }
  })
})
