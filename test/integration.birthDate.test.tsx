import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { a11yProblems } from './a11y'
import { htmlOf, openWindow, studentBrowser } from './accountPages.helpers'
import { fakeMail, newEmail, PASSWORD, row, settle, waiting } from './accounts.helpers'
import { ANSWERS, offering, staffBrowser, whileHeld } from './applications.helpers'
import { asUser, boxes, correct, corrections, dayOf, groupOf, inLetters, NOTE, page as panelPage, putDate, putDay, staffFields, staffHtml, staffView } from './birthDate.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { deletePerson } from '../src/accounts/deletePerson'
import { dublinToday } from '../src/accounts/rules'

const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('@payloadcms/ui', async () => (await import('./birthDate.helpers')).panel)

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let admin: Awaited<ReturnType<typeof staffBrowser>>
let second: typeof admin
let adviser: typeof admin
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  admin = await staffBrowser(payload, 'admin')
  second = await staffBrowser(payload, 'admin')
  adviser = await staffBrowser(payload, 'adviser')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
const zone = process.env.TZ
beforeEach(() => {
  mail.length = waiting.length = panelPage.toasts.length = 0
  refresh.mockClear()
})
afterEach(() => {
  if (zone === undefined) delete process.env.TZ
  else process.env.TZ = zone
})

const [OLD, NEW] = ['1987-04-03', '1987-03-04']
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const stored = async (table: 'accounts' | 'applications', id: string) => {
  const [found] = await q(`SELECT * FROM ${table} WHERE id = $1`, [id])
  return { ...found, updated_at: null } as Record<string, unknown>
}
// A student in a browser, with one application that was sent, or only begun.
const student = async ({ send = true, born = OLD } = {}) => {
  const s = await studentBrowser(payload, { dateOfBirth: `${born}T00:00:00.000Z` })
  const { id: application } = await s.post('/applications/start', { offering: await offering(payload) })
  if (send) {
    await s.post(`/applications/${application}/answers`, { answers: ANSWERS })
    await s.post(`/applications/${application}/send`, {})
  }
  waiting.length = 0 // the emails about sending
  return Object.assign(s, { application })
}
// The correction was refused and left no trace.
const nothing = async (s: { id: string; application: string }, day = OLD) => {
  expect(await dayOf(payload, s.id)).toBe(day)
  expect(await corrections(payload, s.application)).toEqual([])
}

describe('what a student sees', () => {
  it('3 April 2000, chosen in the three boxes, is stored as that day (B1)', async () => {
    const w = await openWindow()
    try {
      for (const [place, day] of [['America/Los_Angeles', '2000-04-03'], ['Pacific/Kiritimati', '2000-02-29']]) {
        process.env.TZ = place
        const email = newEmail()
        await w.open(new Browser(), '/account/sign-up')
        w.fill({ name: 'Test Student', email, dateOfBirth: day, password: PASSWORD, privacyNotice: true })
        w.press('Create account')
        await w.says('Check your email')
        await settle()
        expect(await dayOf(payload, (await row(payload, email))!.id as string)).toBe(day)
      }
    } finally {
      await w.close()
    }
  })

  it('31 February gets words at the boxes from the real server or before it, and nothing is stored (B1)', async () => {
    const w = await openWindow()
    try {
      const email = newEmail()
      await w.open(new Browser(), '/account/sign-up')
      w.fill({ name: 'Test Student', email, password: PASSWORD, privacyNotice: true })
      putDate(w.$('form'), { day: '31', month: 2, year: '2000' })
      w.press('Create account')
      await vi.waitFor(() => expect(groupOf(boxes(w.$('form')).day).group.textContent).toMatch(/real|exist|valid/i), 5_000)
      expect(w.text()).not.toMatch(/YYYY|MM-DD/i)
      await settle()
      expect(await row(payload, email)).toBeUndefined()
    } finally {
      await w.close()
    }
  })

  it.each(['America/Los_Angeles', 'Pacific/Kiritimati'])('the profile shows the month in letters, on a server in %s too, and says whom to ask when it is wrong (B2)', async (place) => {
    process.env.TZ = place
    const html = await htmlOf(await student(), '/account/profile')
    expect(html.replace(/<!-- -->/g, '')).toContain('3 April 1987')
    expect(html).not.toContain(OLD)
    const near = html.slice(html.indexOf('April 1987'), html.indexOf('<form', html.indexOf('April 1987'))).replace(/<[^>]+>/g, ' ')
    expect(near).toMatch(/wrong|not right|mistake|incorrect/i)
    expect(near).toMatch(/adviser|message|write to|ask|contact/i)
  })

  it('after a correction: the new day on the profile and in the download, and no step on any page (B5)', async () => {
    const s = await student()
    const pages = ['/account', '/account/applications', `/account/applications/${s.application}`]
    const before = await Promise.all(pages.map((page) => htmlOf(s, page)))
    expect((await correct(admin, s.application, OLD, NEW)).status).toBe(200)
    expect(await Promise.all(pages.map((page) => htmlOf(s, page)))).toEqual(before)
    // The clean-up of a closed application empties the notes, and the row must still be no step then (src/jobs/retention.ts).
    await q('UPDATE application_events SET note = NULL WHERE application_id = $1', [s.application])
    expect(await htmlOf(s, pages[2])).toBe(before[2])
    expect((await htmlOf(s, '/account/profile')).replace(/<!-- -->/g, '')).toContain(inLetters(NEW))
    const file = await s.send('POST', '/accounts/export', { format: 'json', currentPassword: PASSWORD })
    expect(file.body.account.dateOfBirth).toBe(NEW)
    expect(JSON.stringify(file.body)).not.toContain(OLD)
  })
})

describe('POST /api/applications/:id/birth-date', () => {
  it('writes the date and one row of who did it, and touches nothing else (B4, B5)', async () => {
    const s = await student()
    const sessions = () => q('SELECT * FROM accounts_sessions WHERE _parent_id = $1 ORDER BY id', [s.id])
    const [account, application, open] = [await stored('accounts', s.id), await stored('applications', s.application), await sessions()]
    const { status, body } = await correct(admin, s.application, OLD, NEW)
    expect([status, typeof body.message]).toEqual([200, 'string'])
    expect(await dayOf(payload, s.id)).toBe(NEW)
    expect(await stored('accounts', s.id)).toEqual({ ...account, date_of_birth: new Date(`${NEW}T00:00:00.000Z`) })
    expect(await stored('applications', s.application)).toEqual(application)
    expect(await sessions()).toEqual(open)
    expect((await s.send('GET', '/accounts/me')).body.user.id).toBe(s.id)
    expect(await corrections(payload, s.application)).toEqual([{ from_status: 'sent_to_iec', to_status: 'sent_to_iec', by_user_id: admin.id, by_account_id: null, note: NOTE }])
    await settle()
    expect(mail).toEqual([])
    // In the History, for an Adviser too, with the name of who did it and no date in it.
    const [step] = (await adviser.send('GET', `/applications/${s.application}`)).body.history.docs
    expect(step).toMatchObject({ note: NOTE, byName: 'admin', fromStatus: 'sent_to_iec', toStatus: 'sent_to_iec' })
    expect(JSON.stringify(step)).not.toMatch(/1987|April|March/)
    // It can be corrected again, and each time is a row.
    expect((await correct(second, s.application, NEW, '1987-02-28')).status).toBe(200)
    expect((await corrections(payload, s.application)).map((e) => e.by_user_id)).toEqual([admin.id, second.id])
  })

  it('a closed application of a living account works, and stays closed (B4)', async () => {
    const s = await student()
    expect((await adviser.change(s.application, { status: 'refused' })).status).toBe(200)
    const before = await stored('applications', s.application)
    expect((await correct(admin, s.application, OLD, NEW)).status).toBe(200)
    expect(await stored('applications', s.application)).toEqual(before)
    expect(await corrections(payload, s.application)).toMatchObject([{ from_status: 'refused', to_status: 'refused' }])
  })

  it('18 today is accepted; two days short is refused with what to do instead (B4)', async () => {
    const [today, later] = [dublinToday(new Date()), dublinToday(new Date(Date.now() + 2 * 86_400_000))].map((day) => `${Number(day.slice(0, 4)) - 18}${day.slice(4)}`)
    const s = await student()
    const refused = await correct(admin, s.application, OLD, later === `${later.slice(0, 4)}-02-29` ? '2015-01-01' : later)
    expect(refused.status).toBe(400)
    expect(JSON.stringify(refused.body)).toMatch(/18/)
    expect(JSON.stringify(refused.body)).toMatch(/owner/i)
    expect(JSON.stringify(refused.body)).toMatch(/privacy/i)
    await nothing(s)
    expect((await correct(admin, s.application, OLD, today)).status).toBe(200)
    expect(await dayOf(payload, s.id)).toBe(today)
  })

  it('days that do not exist, or before 1900, are refused; 29 February of a leap year is a day (B4)', async () => {
    const s = await student()
    for (const day of ['1987-02-31', '1987-02-29', '1987-04-31', '1899-12-31', '0000-01-01', '122000-01-01', '03/04/1987', '1987-4-3']) {
      expect([day, (await correct(admin, s.application, OLD, day)).status]).toEqual([day, 400])
    }
    await nothing(s)
    expect((await correct(admin, s.application, OLD, '1988-02-29')).status).toBe(200)
    expect(await dayOf(payload, s.id)).toBe('1988-02-29')
  })

  it('409 when the stored date is another one than `was`; the same date again writes nothing (B4)', async () => {
    const s = await student()
    const stale = await correct(admin, s.application, '1987-04-04', NEW)
    expect([stale.status, stale.body.errors[0].message]).toEqual([409, expect.stringMatching(/chang/i)])
    expect([400, 409]).toContain((await correct(admin, s.application, OLD, OLD)).status)
    await nothing(s)
  })

  it('an application that was not sent, or whose account is gone, or that does not exist: 409 or 404, nothing written (B4)', async () => {
    const [draft, gone] = [await student({ send: false }), await student()]
    expect(await deletePerson(payload, gone.id)).toBe(true)
    const rows = async () => q('SELECT * FROM application_events WHERE application_id = ANY($1) ORDER BY id', [[draft.application, gone.application]])
    const before = await rows()
    for (const id of [draft.application, gone.application, crypto.randomUUID()]) {
      const { status, body } = await correct(admin, id, OLD, NEW)
      expect([404, 409]).toContain(status)
      expect(body.errors[0].message, 'an answer of the endpoint, not of a route that is missing').not.toMatch(/route/i)
    }
    expect(await rows()).toEqual(before)
    await nothing(draft)
  })
})

describe('at the same moment', () => {
  it('two Admins: one wins, one is told, one row', async () => {
    for (let i = 0; i < 4; i++) {
      const s = await student()
      const days = [NEW, '1988-05-06']
      const answers = await Promise.all([correct(admin, s.application, OLD, days[0]), correct(second, s.application, OLD, days[1])])
      expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
      const winner = answers.findIndex((a) => a.status === 200)
      expect(await dayOf(payload, s.id)).toBe(days[winner])
      expect(await corrections(payload, s.application)).toMatchObject([{ by_user_id: [admin, second][winner].id }])
    }
  })

  it('the date is compared, and the status read, under the lock', async () => {
    const s = await student()
    const late = await whileHeld(payload, [`UPDATE accounts SET date_of_birth = '1990-01-01T00:00:00Z' WHERE id = $1`, s.id], () => correct(admin, s.application, OLD, NEW))
    expect(late.status).toBe(409)
    await nothing(s, '1990-01-01')
    // The lock on the application can be had meanwhile: the account comes first.
    const lock = ['SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', s.id] as [string, string]
    const done = await whileHeld(payload, lock, () => correct(admin, s.application, '1990-01-01', NEW), [
      ['SELECT 1 FROM applications WHERE id = $1 FOR UPDATE NOWAIT', s.application],
      [`UPDATE applications SET status = 'offer' WHERE id = $1`, s.application],
    ])
    expect(done.status).toBe(200)
    expect(await corrections(payload, s.application)).toMatchObject([{ from_status: 'offer', to_status: 'offer' }])
  })

  it('a student who deletes the account, and a status change: never a server error, never half', async () => {
    for (let i = 0; i < 6; i++) {
      const s = await student()
      const [gone, answer, change] = await Promise.all([deletePerson(payload, s.id), correct(admin, s.application, OLD, NEW), adviser.change(s.application, { status: 'offer' })])
      expect(gone).toBe(true)
      expect([200, 404, 409]).toContain(answer.status)
      expect([200, 400]).toContain(change.status)
      expect(await dayOf(payload, s.id)).toBeUndefined()
      expect(await corrections(payload, s.application), 'the notes go with the account').toEqual([])
      expect((await correct(admin, s.application, OLD, NEW)).body.errors[0].message).not.toMatch(/route/i)
    }
  })

  // The row of who did it, or the date, cannot be written: a trigger refuses it, and counts that it was asked.
  it.each([
    ['application_events', `NEW.note = '${NOTE}'`, 'INSERT'],
    ['accounts', 'NEW.date_of_birth IS DISTINCT FROM OLD.date_of_birth', 'UPDATE'],
  ])('no row, no correction, and the other way round: %s fails', async (table, when, operation) => {
    const s = await student()
    await q('CREATE SEQUENCE birth_date_asked')
    await q(`CREATE FUNCTION birth_date_fails() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM nextval('public.birth_date_asked'); RAISE EXCEPTION 'refused by the test'; END $$`)
    await q(`CREATE TRIGGER birth_date_fails BEFORE ${operation} ON ${table} FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION birth_date_fails()`)
    try {
      const answer = await correct(admin, s.application, OLD, NEW).catch(() => null) // a 500 is in no openapi.json, which the helper reports
      expect(answer?.status).not.toBe(200)
      expect(await q('SELECT is_called FROM birth_date_asked')).toEqual([{ is_called: true }])
    } finally {
      await q(`DROP TRIGGER birth_date_fails ON ${table}`)
      await q('DROP FUNCTION birth_date_fails')
      await q('DROP SEQUENCE birth_date_asked')
    }
    await nothing(s)
    expect((await correct(admin, s.application, OLD, NEW)).status, 'no lock is left behind').toBe(200)
  })
})

describe('on the page of the application', () => {
  it.each(['America/Los_Angeles', 'Pacific/Kiritimati'])('an Adviser reads the date in letters and what to do with it, and has nothing to press (B3), server in %s', async (place) => {
    process.env.TZ = place
    const s = await student()
    const html = await staffHtml(payload, await asUser(payload, adviser.id), s.application)
    expect(html).toContain('3 April 1987')
    expect(html).toMatch(/passport/i)
    expect(html).not.toMatch(/<(button|input|select)/)
    expect(await a11yProblems(`<!DOCTYPE html><html lang="en"><body><main><h1>x</h1><h2>x</h2>${html}</main></body></html>`)).toEqual([])
  })

  it('the import map of the admin panel knows the new field, or it would be empty there', async () => {
    const paths = staffFields(payload).map(({ place }) => (typeof place === 'string' ? place : place.path))
    const { readFileSync } = await import('node:fs')
    const map = readFileSync('src/app/(payload)/admin/importMap.js', 'utf8')
    expect(paths.length).toBeGreaterThan(0)
    for (const path of paths) expect(map).toContain(`"${path}`)
  })

  describe('an Admin corrects it there (B4)', () => {
    let w: Awaited<ReturnType<typeof openWindow>>
    let s: Awaited<ReturnType<typeof student>>
    let ask: ReturnType<typeof vi.fn>
    const outer = vi.fn((event: { preventDefault: () => void }) => event.preventDefault())
    // Payload's own form is around every field of the page.
    const draw = async () => w.showPart(admin, <form onSubmit={outer}>{await staffView(payload, await asUser(payload, admin.id), s.application)}</form>)
    beforeEach(async () => {
      s = await student()
      panelPage.id = s.application
      w = await openWindow()
      ask = vi.fn(() => true)
      Object.assign(w.window, { confirm: ask })
      outer.mockClear()
      await draw()
    })
    afterEach(() => w.close())
    const pause = () => new Promise((r) => setTimeout(r, 30))
    const buttons = () => [...w.window.document.querySelectorAll('button')] as unknown as HTMLButtonElement[]
    const click = async (name: RegExp) => {
      const found = buttons().filter((b) => name.test(b.textContent!)).at(-1)
      if (!found) throw new Error(`no button ${name}: ${w.window.document.body.innerHTML}`)
      found.click()
      await pause()
    }
    const DO = /correct|change|save/i
    const said = () => `${w.text()} ${panelPage.toasts.join(' ')}`
    // The boxes may be there at once or after a first button. The question may be the browser's own or one on the page.
    const enter = async (day: string | { day: string; month: number; year: string }) => {
      if (!w.window.document.querySelector('select, input:not([type=hidden])')) await click(DO)
      if (typeof day === 'string') putDay(w.$('form'), day)
      else putDate(w.$('form'), day)
      await pause()
      await click(DO)
    }
    const questions = () => [...ask.mock.calls.map(([text]) => String(text)), ...(buttons().some((b) => /^yes/i.test(b.textContent!)) ? [w.text()!] : [])]
    const yes = async () => void (buttons().some((b) => /^yes/i.test(b.textContent!)) && (await click(/^yes/i)))

    it('sees the date and the same words as the Adviser, in no form of its own: Payload\'s is around it', async () => {
      expect(w.text()).toContain('3 April 1987')
      expect(w.text()).toMatch(/passport/i)
      if (!w.window.document.querySelector('select')) await click(DO)
      expect(w.window.document.querySelectorAll('form form')).toHaveLength(0)
      expect(w.window.document.querySelector('input[type=date]')).toBeNull()
      expect(groupOf(boxes(w.$('form')).day).name).toMatch(/date of birth/i)
      expect(await a11yProblems(`<!DOCTYPE html><html lang="en"><body><main><h1>x</h1><h2>x</h2>${w.$('form').innerHTML}</main></body></html>`)).toEqual([])
    })

    it('is asked once, with the old and the new date, then it is done and the application itself is not saved', async () => {
      await enter(NEW)
      expect(questions()).toHaveLength(1)
      expect(questions()[0]).toContain(inLetters(OLD))
      expect(questions()[0]).toContain(inLetters(NEW))
      await yes()
      await vi.waitFor(async () => expect(await dayOf(payload, s.id)).toBe(NEW), 5_000)
      await vi.waitFor(() => expect(said()).toMatch(/corrected|changed|saved/i), 5_000)
      expect(w.sent).toEqual([`POST /applications/${s.application}/birth-date`])
      expect(outer).not.toHaveBeenCalled()
      expect(refresh.mock.calls.length > 0 || w.text()!.includes(inLetters(NEW)), 'the page shows it').toBe(true)
      expect(await corrections(payload, s.application)).toHaveLength(1)
    })

    it('"No" sends nothing', async () => {
      ask.mockReturnValue(false)
      await enter(NEW)
      expect(questions()).toHaveLength(1)
      await pause()
      expect(w.sent).toEqual([])
      await nothing(s)
    })

    it('31 February, under 18, and a date changed meanwhile: the reason is on the page, what was chosen stays', async () => {
      await enter({ day: '31', month: 2, year: '1987' })
      await yes()
      await vi.waitFor(() => expect(said()).toMatch(/real|exist|valid/i), 5_000)
      expect(said()).not.toMatch(/YYYY|MM-DD/i)
      expect(boxes(w.$('form')).day.value).toBe('31')
      await enter('2015-01-31')
      await yes()
      await vi.waitFor(() => expect(said()).toMatch(/owner/i), 5_000)
      expect(said()).toMatch(/privacy/i)
      await nothing(s)
      await q(`UPDATE accounts SET date_of_birth = '1990-01-01T00:00:00Z' WHERE id = $1`, [s.id])
      panelPage.toasts.length = 0
      await enter(NEW)
      await yes()
      await vi.waitFor(() => expect(said()).toMatch(/meanwhile|just now|changed/i), 5_000)
      await nothing(s, '1990-01-01')
      expect(boxes(w.$('form')).year.value).toBe('1987')
    })

    it('no answer from the server is not told as a failure', async () => {
      w.answerWith(async () => Promise.reject(new TypeError('Failed to fetch')))
      await enter(NEW)
      await yes()
      await vi.waitFor(() => expect(said()).toMatch(/may have|may or may not/i), 5_000)
      expect(boxes(w.$('form')).year.value).toBe('1987')
    })

    it('pressed twice at once it sends one', async () => {
      const slow = Promise.withResolvers<Response>()
      w.answerWith(() => slow.promise)
      await enter(NEW)
      await yes()
      for (const b of buttons().filter((x) => DO.test(x.textContent!))) b.click()
      await pause()
      expect(w.sent).toHaveLength(1)
      slow.resolve(Response.json({ message: 'ok' }))
      await pause()
    })

    it('a box that is empty sends nothing', async () => {
      await enter({ day: '4', month: 3, year: '' })
      await yes()
      expect(w.sent).toEqual([])
      expect(said()).not.toMatch(/YYYY|MM-DD/i)
      await nothing(s)
    })
  })
})
