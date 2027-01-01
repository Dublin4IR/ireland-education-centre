import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeMail, settle, waiting } from './accounts.helpers'
import { applicant, staffBrowser } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { makeRow, op, publish } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { newMeet, newSlot } from './portal.helpers'
import { deletePerson } from '../src/accounts/deletePerson'
import { TooManyToDelete } from '../src/jobs/due'
import { deleteOldCases, deleteOldPapers } from '../src/jobs/retention'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  boss = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())
beforeEach(async () => {
  mail = fakeMail(payload)
  waiting.length = 0
  await q(payload, 'DELETE FROM form_rate')
})

const state = async (id: string) => (await q(payload, `SELECT _status AS live, (SELECT count(*)::int FROM _guide_pages_v v WHERE v.parent_id = g.id AND version__status = 'published') AS kept FROM guide_pages g WHERE id = $1`, [id]))[0]
const OPTIONS = ['', 'draft=true', 'draft=false', 'autosave=true', 'autosave=true&draft=true', 'publishAllLocales=true', 'publishAllLocales=true&draft=true', 'publishSpecificLocale=en', 'locale=all', 'locale=all&draft=true', 'trash=true', 'select[title]=true', 'select[_status]=false', 'depth=0&overrideLock=false']

// The attacks on fix round 6 that did not get through.
describe('what is on the site always has a published version', () => {
  it('whatever option a page is made, saved, restored or copied with', async () => {
    const wrong: unknown[] = []
    const look = async (how: string, id?: string) => {
      const now = id && (await state(id))
      if (now && now.live === 'published' && !now.kept) wrong.push([how, now])
    }
    for (const o of OPTIONS) {
      const row = () => makeRow(payload, 'guide-pages')
      const made = await boss.send('POST', `/guide-pages?${o}`, { ...(await row()), _status: 'published' })
      await look(`made ${o}`, made.body.doc?.id)
      const { id } = await op(payload, 'create', 'guide-pages', await row(), { draft: true })
      await boss.send('PATCH', `/guide-pages/${id}?${o}`, { _status: 'published' })
      await look(`saved ${o}`, id)
      const many = await op(payload, 'create', 'guide-pages', await row(), { draft: true })
      await boss.send('PATCH', `/guide-pages?${o}&where[id][equals]=${many.id}`, { _status: 'published' })
      await look(`many ${o}`, many.id)
      const live = await publish(payload, 'guide-pages')
      await op(payload, 'update', 'guide-pages', { _status: 'draft', title: 'x' }, { id: live.id })
      const before = (await state(live.id)).kept
      const [{ id: version }] = await q(payload, `SELECT id FROM _guide_pages_v WHERE parent_id = $1 AND version__status = 'published'`, [live.id])
      await boss.send('POST', `/guide-pages/versions/${version}?${o}`)
      await look(`restored ${o}`, live.id)
      if ((await state(live.id)).kept < before) wrong.push(['fewer after a restore', o])
      const copy = await boss.send('POST', `/guide-pages/${live.id}/duplicate?${o}`, { _status: 'published', slug: `c-${crypto.randomUUID()}` })
      await look(`copied ${o}`, copy.body.doc?.id)
    }
    expect(wrong).toEqual([])
  })
})

// Any answer but a 500, and no error of the database. A clean-up may stop at its cap when other files left many rows here.
const ok = (r: unknown) => (r instanceof TooManyToDelete ? null : r instanceof Error ? ((r as { cause?: { code?: string } }).cause?.code ?? r.message) : typeof r === 'object' && r && 'status' in r ? ((r as { status: number }).status >= 500 ? r : null) : null)
const all = async (...work: (() => Promise<unknown>)[]) => (await Promise.all(work.map((one) => one().catch((e: Error) => e)))).map(ok).filter(Boolean)

describe('many at the same moment meet none of the five rules', () => {
  it('an application: sent, closed, opened again, cleaned up, deleted with its account', async () => {
    const adviser = await staffBrowser(payload, 'adviser')
    const wrong: unknown[] = []
    const late = new Date(Date.now() + 20 * 365 * 86_400_000)
    for (let n = 0; n < 6; n++) {
      const s = await applicant(payload)
      const [draft, sent, closed] = [await s.start(), await s.sent(), await s.sent()]
      await s.answer(draft)
      await boss.change(closed, { status: 'refused' })
      wrong.push(...(await all(
        () => s.post(`/applications/${draft}/send`, {}),
        () => s.post(`/applications/${draft}/delete`, {}),
        () => adviser.change(sent, { status: 'withdrawn' }),
        () => boss.change(sent, { status: 'offer' }),
        () => boss.change(closed, { status: 'offer', loadedStatus: 'refused' }),
        () => boss.change(draft, { status: 'started' }),
        () => deleteOldPapers(payload, late),
        () => deleteOldCases(payload, late),
        ...(n % 2 ? [() => deletePerson(payload, s.id)] : []),
      )))
    }
    await settle()
    expect(wrong).toEqual([])
  }, 60_000)

  it('a time: booked by staff, withdrawn, given away and its student deleted', async () => {
    const wrong: unknown[] = []
    for (let n = 0; n < 8; n++) {
      const [s, adviser, other] = [await applicant(payload), await staffBrowser(payload, 'adviser'), await newStaff(payload, 'adviser')]
      const [a, b] = [await newSlot(payload, adviser.id), await newSlot(payload, adviser.id, `now() + interval '2 days'`)]
      wrong.push(...(await all(
        () => adviser.send('POST', '/consultation-slots/book-for', { slot: a, student: s.id }),
        () => boss.send('POST', '/consultation-slots/book-for', { slot: b, student: s.id }),
        () => adviser.send('POST', '/consultation-slots/withdraw', { slot: a }),
        () => boss.send('POST', '/consultation-slots/reassign', { slot: b, adviser: other.id, meetLink: newMeet() }),
        () => boss.send('POST', '/consultation-slots/cancel-for', { slot: a, student: s.id }),
        () => adviser.login(adviser.email),
        ...(n % 3 ? [] : [() => deletePerson(payload, s.id)]),
        () => boss.send('PATCH', `/users/${adviser.id}`, n % 2 ? { role: 'editor' } : { deactivatedAt: '2001-01-01T00:00:00.000Z' }),
      )))
    }
    await settle()
    expect(wrong).toEqual([])
  }, 60_000)

  it('a place in a company: invited, joined, taken out, and its person deleted', async () => {
    const sales = await staffBrowser(payload, 'sales')
    const wrong: unknown[] = []
    for (let n = 0; n < 5; n++) {
      const c = await newCompany(payload, mail, sales)
      const quote = await newQuote(payload, { email: c.member.email })
      wrong.push(...(await all(
        () => c.admin.send('POST', '/company-members/invite', { company: c.company, email: c.member.email, role: 'member' }),
        () => c.admin.send('POST', '/company-members/remove', { member: c.memberRow }),
        () => c.admin.send('POST', '/company-members/set-role', { member: c.memberRow, role: 'company_admin' }),
        () => boss.send('POST', '/company-members/remove', { member: c.adminRow }),
        () => sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id, newCompany: true }),
        () => deletePerson(payload, c.member.id),
        () => deletePerson(payload, c.admin.id),
      )))
    }
    await settle()
    expect(wrong).toEqual([])
  }, 60_000)
})
