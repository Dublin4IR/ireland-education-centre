import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { openWindow, studentBrowser } from './accountPages.helpers'
import { fakeMail, waiting } from './accounts.helpers'
import { ANSWERS, applicant, offering, staffBrowser, whileHeld } from './applications.helpers'
import { payloadInstance, staff } from './helpers'
import { PASSWORD } from './http'
import openapi from '../openapi.json'
import { messageError } from '../src/messages/messages'
import { MessagesView } from '../src/components/MessagesView'
import { countAt, spoken, wait, type Box } from './typedText.helpers'

// S1 to S7 with the real pages, the real endpoints and the real database. The forms alone, with every odd case of the
// browser: unit.typedText.test.tsx.
const refresh = vi.hoisted(() => vi.fn())
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh }) }))
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let w: Awaited<ReturnType<typeof openWindow>>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1') // so each browser has its own address and its own form limit
  payload = await payloadInstance()
  fakeMail(payload)
  payload.logger.level = 'silent'
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(async () => {
  waiting.length = 0
  refresh.mockReset()
  w = await openWindow()
})
afterEach(() => w.close())

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const row = async (id: string) => (await q('SELECT answers, submitted_at IS NOT NULL AS sent, status FROM applications WHERE id = $1', [id]))[0] as { answers: Record<string, unknown> | null; sent: boolean; status: string }
const answersOf = async (id: string) => (await row(id)).answers
// Those of ANSWERS or another set, without some of them.
const without = (answers: object, ...names: string[]) => Object.fromEntries(Object.entries(answers).filter(([name]) => !names.includes(name)))
const LOCK = 'SELECT 1 FROM applications WHERE id = $1 FOR UPDATE'

describe('S1: the endpoint changes the answers it gets', () => {
  const draft = async (answers?: object) => {
    const s = await applicant(payload)
    const id = await s.start()
    if (answers) expect((await s.answer(id, answers)).status).toBe(200)
    return { s, id }
  }

  it('sets what it gets, clears what comes empty, and leaves the rest alone', async () => {
    const { s, id } = await draft(ANSWERS)
    expect((await s.answer(id, { nationality: ' Changed ', note: 'New' })).status).toBe(200)
    expect(await answersOf(id)).toEqual({ ...ANSWERS, nationality: 'Changed', note: 'New' })
    expect((await s.answer(id, { note: '', workExperience: null, studyGaps: ' \n ' })).status).toBe(200)
    expect(await answersOf(id)).toEqual({ ...without(ANSWERS, 'workExperience', 'studyGaps'), nationality: 'Changed' })
  })

  it('the first save of an application needs no stored answers', async () => {
    const { s, id } = await draft()
    expect((await s.answer(id, { payment: 'loan' })).status).toBe(200)
    expect(await answersOf(id)).toEqual({ payment: 'loan' })
  })

  it('a caller that sends the whole set gets the whole set', async () => {
    const { s, id } = await draft({ ...ANSWERS, note: 'old' })
    const whole = { ...ANSWERS, nationality: 'Changed', qualificationYear: 2020, note: '' }
    expect((await s.answer(id, whole)).status).toBe(200)
    expect(await answersOf(id)).toEqual({ ...ANSWERS, nationality: 'Changed', qualificationYear: 2020 })
  })

  it('no answers at all change nothing', async () => {
    const { s, id } = await draft(ANSWERS)
    await s.answer(id, {})
    expect(await answersOf(id)).toEqual(ANSWERS)
  })

  it('one wrong answer: refused at its name, and the good ones next to it are not stored', async () => {
    const { s, id } = await draft(ANSWERS)
    const { status, json } = await s.answer(id, { nationality: 'Changed', note: 'x'.repeat(2001) })
    expect(status).toBe(400)
    expect(json.errors[0].data.errors).toEqual([{ path: 'note', message: 'Use at most 2000 characters.' }])
    expect(await answersOf(id)).toEqual(ANSWERS)
  })

  // The rule is about what is stored in the end, not about what one tab sends.
  it('no test name or score is stored without a test taken', async () => {
    const rest = without(ANSWERS, 'englishTestName', 'englishTestScore')
    for (const englishTest of ['not_yet', '']) {
      const { s, id } = await draft(ANSWERS)
      await s.answer(id, { englishTest })
      const now = (await answersOf(id))!
      if (now.englishTest === 'taken') expect(now).toEqual(ANSWERS) // refused as a whole is fine too
      else expect(now).toEqual({ ...rest, englishTest: englishTest || undefined })
    }
    for (const stored of [{ englishTest: 'not_yet' }, {}]) {
      const { s, id } = await draft(stored)
      await s.answer(id, { englishTestScore: '7', englishTestName: 'ETAPP' })
      expect(await answersOf(id)).toEqual(stored)
    }
    const { s, id } = await draft(ANSWERS)
    expect((await s.answer(id, { englishTestScore: '8.0' })).status).toBe(200) // the stored test counts
    expect(await answersOf(id)).toEqual({ ...ANSWERS, englishTestScore: '8.0' })
  })

  it('two at one moment that change different answers both stay', async () => {
    const { s, id } = await draft(ANSWERS)
    // The other connection has written and not finished; this save waits for it and then sees what it wrote.
    const other = `UPDATE applications SET answers = answers || '{"note": "from the other tab"}' WHERE id = $1`
    expect((await whileHeld(payload, [other, id], () => s.answer(id, { nationality: 'from this tab' }))).status).toBe(200)
    expect(await answersOf(id)).toEqual({ ...ANSWERS, note: 'from the other tab', nationality: 'from this tab' })
  })

  it('the same answer in both: the last one wins, and nothing else changes', async () => {
    const { s, id } = await draft(ANSWERS)
    const other = `UPDATE applications SET answers = answers || '{"nationality": "first"}' WHERE id = $1`
    expect((await whileHeld(payload, [other, id], () => s.answer(id, { nationality: 'last' }))).status).toBe(200)
    expect(await answersOf(id)).toEqual({ ...ANSWERS, nationality: 'last' })
  })

  it('the rule on the test holds for what the other one has just stored', async () => {
    const { s, id } = await draft(ANSWERS)
    const other = `UPDATE applications SET answers = answers - 'englishTestName' - 'englishTestScore' || '{"englishTest": "not_yet"}' WHERE id = $1`
    await whileHeld(payload, [other, id], () => s.answer(id, { englishTestScore: '9' }))
    const now = (await answersOf(id))!
    expect(now.englishTest === 'taken' || !('englishTestScore' in now), JSON.stringify(now)).toBe(true)
  })

  it('all questions at once, one save each, five times over', async () => {
    const { s, id } = await draft()
    for (let round = 0; round < 5; round++) {
      const plain = without({ ...ANSWERS, nationality: `n${"x".repeat(round)}`, note: `note ${round}` }, 'englishTestName', 'englishTestScore')
      const saves = await Promise.all(Object.entries(plain).map(([key, value]) => s.answer(id, { [key]: value })))
      expect(saves.map((a) => a.status)).toEqual(saves.map(() => 200))
      expect(await answersOf(id)).toEqual(plain)
    }
  })

  it('exactly the limit is stored whole, also emoji and line breaks; one more is refused', async () => {
    const { s, id } = await draft()
    for (const note of ['x'.repeat(2000), '😀'.repeat(1000), `${'x\n'.repeat(999)}xx`, 'é'.repeat(2000)]) {
      expect((await s.answer(id, { note })).status).toBe(200)
      expect((await answersOf(id))!.note).toBe(note)
      expect((await s.answer(id, { note: `${note}x` })).status).toBe(400)
      expect((await answersOf(id))!.note).toBe(note)
    }
    expect((await s.answer(id, { note: `  ${'y'.repeat(2000)}\r\n` })).status).toBe(200) // what is at the ends is not stored, so not counted
    expect((await answersOf(id))!.note).toBe('y'.repeat(2000))
  })

  it('openapi.json says what it does', () => {
    const { description } = openapi.paths['/applications/{id}/answers'].post
    expect(description).not.toMatch(/replaces what was stored|whole set each time/i)
  })
})

describe('two tabs', () => {
  const draft = async (answers: object = ANSWERS) => {
    const s = await studentBrowser(payload)
    const { id } = await s.post('/applications/start', { offering: await offering(payload) })
    const other = (change: object) => s.post(`/applications/${id}/answers`, { answers: change })
    if (Object.keys(answers).length) await other(answers)
    const page = `/account/applications/${id}`
    await w.open(s, page)
    refresh.mockImplementation(() => void w.redraw(page)) // as Next does: the page reads its data again and stays
    return { s, id, page, other }
  }
  const free = (button: string) => vi.waitFor(() => expect(w.button(button).getAttribute('aria-disabled')).toBe('false'), 10_000)
  const box = (name: string) => w.$<HTMLInputElement>(`[name=${name}]`)

  it('S1: a save sends what was changed here, and the other tab\'s answer stays', async () => {
    const { id, other } = await draft()
    await other({ note: 'from the other tab', payment: 'loan' })
    w.fill({ nationality: 'from this tab' })
    w.press('Save')
    await w.says('Your answers are saved.')
    expect(await answersOf(id)).toEqual({ ...ANSWERS, nationality: 'from this tab', note: 'from the other tab', payment: 'loan' })
    expect(w.bodies.find((b) => b.answers)!.answers).toEqual({ nationality: 'from this tab' })
  })

  it('S1: emptying a box is a change', async () => {
    const { id } = await draft()
    w.fill({ workExperience: '' })
    w.press('Save')
    await w.says('Your answers are saved.')
    expect(await answersOf(id)).toEqual(without(ANSWERS, 'workExperience'))
  })

  it('S1: nothing changed, nothing sent, and it says so; the same after a save', async () => {
    await draft()
    w.press('Save')
    await w.says('Nothing was changed')
    expect(w.sent).toEqual([])
    w.fill({ note: 'x' })
    w.press('Save')
    await w.says('Your answers are saved.')
    await free('Save')
    w.sent.length = 0
    w.press('Save')
    await w.says('Nothing was changed')
    expect(w.sent.filter((call) => call.startsWith('POST'))).toEqual([])
  })

  // The other tab said "Not yet", and this one, which still shows "Yes", gets a new score.
  it('S1: a typed score that cannot be stored is not reported as saved', async () => {
    const { id, other } = await draft()
    await other({ englishTest: 'not_yet', englishTestName: '', englishTestScore: '' })
    w.fill({ englishTestScore: '9.0' })
    w.press('Save')
    await vi.waitFor(() => expect(w.sent.length).toBeGreaterThan(0))
    await free('Save')
    await wait(100)
    if ((await answersOf(id))!.englishTestScore !== '9.0') expect(w.text()).not.toContain('Your answers are saved.')
  })

  it('S2: with nothing changed anywhere, Send sends', async () => {
    const { id, page } = await draft({ ...ANSWERS, note: 'two\nlines 😀' })
    w.press('Save and send to IEC')
    expect(await w.goes()).toBe(`${page}?done=sent`)
    expect(await row(id)).toMatchObject({ sent: true, answers: { ...ANSWERS, note: 'two\nlines 😀' } })
  })

  it('S2: an application never saved: Send names the open questions, and no other tab', async () => {
    const { id } = await draft({})
    w.press('Save and send to IEC')
    await w.says('is not sent')
    expect(box('nationality').getAttribute('aria-invalid')).toBe('true')
    expect(w.$('[role=alert]').textContent).not.toMatch(/another/i)
    expect((await row(id)).sent).toBe(false)
  })

  it.each([
    ['changed', { payment: 'loan', workExperience: 'Two years' }, { payment: 'loan', workExperience: 'Two years' }],
    ['emptied', { studyGaps: '' }, { studyGaps: '' }],
    ['added to', { note: 'added there' }, { note: 'added there' }],
  ])('S2: %s in another tab: Send does not send, shows it and says so; the second press sends', async (_, change, shown) => {
    const { id, page, other } = await draft()
    await other(change)
    w.press('Save and send to IEC')
    await w.says(/(changed|different).*(another|other) (tab|device)|(another|other) (tab|device).*(changed|different)/is)
    await free('Save and send to IEC')
    expect(w.assign).not.toHaveBeenCalled()
    expect((await row(id)).sent).toBe(false)
    await vi.waitFor(() => {
      for (const [name, value] of Object.entries(shown)) expect(box(name).value, name).toBe(value)
    })
    if ('studyGaps' in change) w.fill({ studyGaps: 'None now' })
    w.press('Save and send to IEC')
    expect(await w.goes()).toBe(`${page}?done=sent`)
    expect(await row(id)).toMatchObject({ sent: true, answers: { ...ANSWERS, ...change, ...('studyGaps' in change && { studyGaps: 'None now' }) } })
  })

  it('S2: what was typed here is not lost by it, and goes with the second press', async () => {
    const { id, page, other } = await draft()
    await other({ payment: 'loan' })
    w.fill({ nationality: 'typed here', note: 'typed here too' })
    w.press('Save and send to IEC')
    await w.says(/(another|other) (tab|device)/i)
    await free('Save and send to IEC')
    expect((await row(id)).sent).toBe(false)
    await vi.waitFor(() => expect(box('payment').value).toBe('loan'))
    expect([box('nationality').value, box('note').value]).toEqual(['typed here', 'typed here too'])
    w.press('Save and send to IEC')
    expect(await w.goes()).toBe(`${page}?done=sent`)
    expect((await row(id)).answers).toEqual({ ...ANSWERS, payment: 'loan', nationality: 'typed here', note: 'typed here too' })
  })

  it('S2: the same box changed in both: what is sent is what the page showed at that press', async () => {
    const { id, other } = await draft()
    await other({ nationality: 'theirs' })
    w.fill({ nationality: 'mine' })
    for (let i = 0; i < 3 && !(await row(id)).sent; i++) {
      const shown = box('nationality').value
      w.press('Save and send to IEC')
      await vi.waitFor(async () => expect((await row(id)).sent || /(another|other) (tab|device)/i.test(w.text())).toBe(true), 10_000)
      await wait(200)
      if ((await row(id)).sent) expect((await answersOf(id))!.nationality).toBe(shown)
    }
    expect((await row(id)).sent).toBe(true)
  })

  it('S4, S5: the login ends, a new sign-in in the same tab: the answers are there again and can be saved', async () => {
    const { s, id, page } = await draft()
    w.fill({ nationality: 'typed before', payment: 'loan' })
    s.jar.clear()
    w.press('Save')
    await w.says(/login has ended/i)
    await w.open(s, w.$('[role=alert] a').getAttribute('href')!)
    w.fill({ email: s.email, password: PASSWORD })
    w.press('Sign in')
    expect(await w.goes()).toBe(page)
    await w.open(s, page)
    await vi.waitFor(() => expect([box('nationality').value, box('payment').value]).toEqual(['typed before', 'loan']))
    await w.says(/not (been )?(yet )?saved/i)
    w.press('Save')
    await w.says('Your answers are saved.')
    expect(await answersOf(id)).toEqual({ ...ANSWERS, nationality: 'typed before', payment: 'loan' })
  })

  it('S5: sign in in a new tab, come back and press again: it is saved', async () => {
    const { s, id } = await draft()
    w.fill({ nationality: 'typed before' })
    s.jar.clear()
    w.press('Save')
    await w.says(/login has ended.*new tab/is)
    await free('Save')
    expect((await s.send('POST', '/accounts/login', { email: s.email, password: PASSWORD })).status).toBe(200) // the new tab
    w.press('Save')
    await w.says('Your answers are saved.')
    expect((await answersOf(id))!.nationality).toBe('typed before')
  })
})

describe('the staff reply', () => {
  const PAGE = '/admin/collections/messages'
  let ann: Awaited<ReturnType<typeof staffBrowser>>
  let ben: typeof ann
  let one: Awaited<ReturnType<typeof studentBrowser>>
  let two: typeof one
  beforeAll(async () => {
    ;[ann, ben, one, two] = [await staffBrowser(payload, 'adviser'), await staffBrowser(payload, 'adviser'), await studentBrowser(payload), await studentBrowser(payload)]
    for (const s of [one, two]) await s.post('/messages/send', { body: 'A question' })
  })
  const view = (as: typeof ann, student?: string) => MessagesView({ payload, user: staff(as.id, 'adviser'), searchParams: student ? { student } : {} } as never)
  const open = (as: typeof ann, student?: string) => w.show(as, student ? `${PAGE}?student=${student}` : PAGE, async () => view(as, student))
  const reply = () => w.$<HTMLTextAreaElement>('textarea')
  const replies = async (student: string) => (await q('SELECT body FROM messages WHERE student_id = $1 AND sender_user_id IS NOT NULL ORDER BY created_at', [student])).map((m) => m.body)
  const TYPED = 'half an answer from Ann'
  const NOT_SAVED = /not (been )?(yet )?(saved|sent)/i

  it('S4: is there again after a reload or another page, with a line that it is not sent, and only at that student', async () => {
    await open(ann, one.id)
    expect(w.text()).not.toMatch(NOT_SAVED)
    w.fill({ body: TYPED })
    await open(ann)
    await open(ann, two.id)
    expect(reply().value).toBe('')
    expect(w.text()).not.toMatch(NOT_SAVED)
    w.fill({ body: 'for the second' })
    await open(ann, one.id)
    await vi.waitFor(() => expect(reply().value).toBe(TYPED))
    expect(w.text()).toMatch(NOT_SAVED)
    await open(ann, two.id)
    await vi.waitFor(() => expect(reply().value).toBe('for the second'))
  })

  it('S4: "Mark as read" leaves it alone', async () => {
    await open(ann, one.id)
    w.fill({ body: TYPED })
    w.answerAt(/\/messages\/read$/, async () => Response.json({ message: 'Marked as read.' }))
    w.press('Mark as read')
    await w.says('Marked as read.')
    expect(reply().value).toBe(TYPED)
    await open(ann, one.id)
    await vi.waitFor(() => expect(reply().value).toBe(TYPED))
  })

  it('S4: is gone once it is sent, and goes out once', async () => {
    const body = `${TYPED} ${Date.now()}`
    await open(ann, one.id)
    w.fill({ body })
    await open(ann, one.id)
    await vi.waitFor(() => expect(reply().value).toBe(body))
    w.press('Send')
    await w.says('Sent.')
    expect(reply().value).toBe('')
    expect(w.stored()).not.toContain(body)
    expect((await replies(one.id)).filter((b) => b === body)).toHaveLength(1)
    await open(ann, one.id)
    await wait()
    expect(reply().value).toBe('')
  })

  it('S4: another member of staff never sees it, and it is gone for good', async () => {
    await open(ann, one.id)
    w.fill({ body: TYPED })
    expect(w.stored()).toContain(TYPED)
    await open(ben, one.id)
    await wait()
    expect(reply().value).toBe('')
    expect(w.text()).not.toMatch(NOT_SAVED)
    expect(w.stored()).not.toContain(TYPED)
    await open(ann, one.id)
    await wait()
    expect(reply().value).toBe('')
  })

  it('S3: is never cut: the count is shown, 5,000 go out, one more is refused at the box', async () => {
    await open(ann, two.id)
    expect(reply().hasAttribute('maxlength')).toBe(false)
    w.fill({ body: 'x'.repeat(41) })
    await wait()
    expect(countAt(reply() as Box, 5000)).toBe(41)
    const before = spoken(w.window.document as unknown as Document)
    w.fill({ body: 'x'.repeat(42) })
    await wait()
    expect(countAt(reply() as Box, 5000)).toBe(42)
    expect(spoken(w.window.document as unknown as Document)).toBe(before)

    const long = 'x'.repeat(5001)
    w.fill({ body: long })
    w.press('Send')
    await wait(100)
    expect(w.sent).toEqual([])
    expect(`${w.text()} ${reply().validationMessage}`).toContain(messageError(long))
    expect(reply().value).toBe(long)
    for (const body of ['y'.repeat(5000), '😀'.repeat(2500), `${'y\n'.repeat(2499)}yy`]) {
      w.fill({ body })
      w.press('Send')
      await vi.waitFor(async () => expect((await replies(two.id)).at(-1)).toBe(body), 10_000)
      await vi.waitFor(() => expect(reply().value).toBe(''))
    }
  })

  it('S5: the login has ended: the words, the text stays, and after a new sign-in the same press sends it', async () => {
    await open(ann, two.id)
    w.fill({ body: TYPED })
    const jar = new Map(ann.jar)
    ann.jar.clear()
    w.press('Send')
    await vi.waitFor(() => expect(w.sent).toHaveLength(1))
    await vi.waitFor(() => expect(w.button('Send').disabled).toBe(false))
    expect(reply().value).toBe(TYPED)
    expect(w.stored()).toContain(TYPED)
    for (const [name, value] of jar) ann.jar.set(name, value)
    w.press('Send')
    await w.says('Sent.')
    expect((await replies(two.id)).at(-1)).toBe(TYPED)
  })

  it('S7: asks before leaving while it holds unsent text, and only then', async () => {
    await open(ann, two.id)
    expect(w.asks()).toBe(false)
    w.fill({ body: 'x' })
    await wait()
    expect(w.asks()).toBe(true)
    w.answerAt(/\/messages\/reply$/, () => Promise.reject(new TypeError('Failed to fetch')))
    w.press('Send')
    await w.says(/no answer/i) // S8
    expect(w.asks()).toBe(true)
    await open(ann, two.id)
    await vi.waitFor(() => expect(reply().value).toBe('x'))
    expect(w.asks()).toBe(true)
    w.press('Send')
    await w.says('Sent.')
    await vi.waitFor(() => expect(w.asks()).toBe(false))
    w.fill({ body: 'y' })
    w.fill({ body: '' })
    await wait()
    expect(w.asks()).toBe(false)
  })
})

it('a save waits for a lock on its row, and one that finds the application gone says so', async () => {
  const s = await applicant(payload)
  const id = await s.start()
  const res = await whileHeld(payload, [LOCK, id], () => s.answer(id, { note: 'x' }), [['DELETE FROM application_events WHERE application_id = $1', id], ['DELETE FROM applications WHERE id = $1', id]])
  expect([404, 409]).toContain(res.status)
})
