import { openStaffPage } from './r4b.form.helpers' // first, for its fake browser
import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { newRow, openPage, saveOn, WORDS, type Place } from './openedVersion.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// P2 and the staff form of P9, pressed in a real Payload form. Each test says what it was on the base (6908bca).
// Assumed: the words "Revert to published" stay on the button, and what the browser does is a part named in the config
// (`admin.components.edit` or a field of type "ui"), as `OpenedVersion` and `Unpublish` are. How the page then asks is open: a dialog
// of Payload or the browser's own question. A repair by the server alone passes too, if the button then tells the person.

let payload: Payload
let one: Awaited<ReturnType<typeof staffBrowser>>
let two: typeof one
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  one = await staffBrowser(payload, 'admin')
  two = await staffBrowser(payload, 'editor')
})
afterAll(() => payload.destroy())

type Doc = Record<string, unknown> & { updatedAt: string; _status: string }
const newest = async ({ path }: Place) => (await one.send('GET', `${path}?draft=true&depth=0`)).body as Doc
const live = async ({ path }: Place) => (await one.send('GET', `${path}?depth=0`)).body as Doc
const colleagueDraft = async (place: Place, word: string) => {
  const res = await saveOn(two, place, word, await openPage(two, place), 'draft')
  expect(res.status, JSON.stringify(res.body)).toBe(200)
}
// A published row with a draft over it, and the page of that draft open at `one`.
const opened = async (slug: 'partners' | 'pages' | 'courses') => {
  const place = await newRow(payload, slug)
  await colleagueDraft(place, 'first draft')
  return { place, page: await openStaffPage(payload, one, slug, place.id!, { hasPublishedDoc: true, unpublishedVersionCount: 1 }) }
}
type Page = Awaited<ReturnType<typeof openStaffPage>>
const revert = async (page: Page) => {
  const [button] = page.buttons(/^revert to published$/i)
  expect(button, page.words()).toBeDefined()
  await page.click(button)
  const confirm = document.querySelector<HTMLElement>('#confirm-action')
  if (confirm) await page.click(confirm)
}

describe('"Revert to published"', () => {
  // red on the base: the colleague's draft is gone without a word
  it.each(['partners', 'pages', 'courses'] as const)('%s: with a newer draft of a colleague it is refused with the words of the other saves, and the draft stays', async (slug) => {
    const { place, page } = await opened(slug)
    try {
      await colleagueDraft(place, 'colleague work')
      const [draft, published] = [await newest(place), await live(place)]
      await revert(page)
      await page.until(() => expect(page.words()).toMatch(WORDS[0]))
      for (const word of WORDS) expect(page.words()).toMatch(word)
      expect([await newest(place), await live(place)]).toEqual([draft, published])
    } finally {
      await page.close()
    }
  })

  // red on the base. A page that only looks before it saves loses this one: the draft comes between the look and the save.
  it('a draft that a colleague saves in the very moment stays too', async () => {
    const { place, page } = await opened('partners')
    try {
      let draft: Doc | undefined
      page.before(async () => {
        await colleagueDraft(place, 'in the last moment')
        draft = await newest(place)
      })
      await revert(page)
      await page.until(() => expect(page.words()).toMatch(WORDS[0]))
      expect(draft).toBeDefined()
      expect(await newest(place)).toEqual(draft)
    } finally {
      await page.close()
    }
  })

  // red on the base: the version a colleague published since is taken without a word
  it('a version that a colleague published since is not taken unseen', async () => {
    const { place, page } = await opened('partners')
    try {
      expect((await saveOn(two, place, 'published since', await openPage(two, place), 'published')).status).toBe(200)
      const before = await newest(place)
      await revert(page)
      await page.until(() => expect(page.words()).toMatch(WORDS[0]))
      expect(await newest(place)).toEqual(before)
    } finally {
      await page.close()
    }
  })

  // green on the base
  it('with nothing newer it works as today, and the same page can go on and save', async () => {
    const { place, page } = await opened('partners')
    try {
      const published = await live(place)
      await revert(page)
      await page.until(() => expect(page.sent.map((s) => s.status)).toEqual([200]))
      const now = await newest(place)
      expect([now._status, now[place.field]]).toEqual(['published', published[place.field]])
      expect((await live(place))[place.field]).toBe(published[place.field])
      expect(JSON.stringify(now)).not.toContain('openedVersion')
      await page.until(() => expect(page.words()).not.toMatch(WORDS[0]))
      await page.settle(100)
      await page.type(place.field, 'https://after-the-revert.test.invalid/')
      await page.save()
      expect(page.sent.map((s) => s.status), page.words()).toEqual([200, 200])
      expect((await newest(place))[place.field]).toBe('https://after-the-revert.test.invalid/')
    } finally {
      await page.close()
    }
  })
})

describe('the staff form of a person (P9)', () => {
  const rowOf = async (id: string) => (await payload.db.pool.query('SELECT name, email, role, deactivated_at FROM users WHERE id = $1', [id])).rows[0]

  // red on the base: the form sends nothing, and the colleague is Admin again
  it('sends what the page was opened with, not what was typed since, and an old page is refused', async () => {
    const { id, email } = await newStaff(payload, 'admin')
    const page = await openStaffPage(payload, one, 'users', id as string)
    try {
      const boss = await staffBrowser(payload, 'admin')
      expect((await boss.send('PATCH', `/users/${id}`, { role: 'editor' })).status).toBe(200)
      const before = await rowOf(id as string)
      await page.type('email', `typed-${email}`)
      await page.save()
      expect(await rowOf(id as string)).toEqual(before)
      expect(page.sent.at(-1)).toMatchObject({ status: 409, body: { email: `typed-${email}`, openedVersion: JSON.stringify(['admin', email, 'admin', null]) } })
      expect(page.words()).toMatch(WORDS[0])
    } finally {
      await page.close()
    }
  })

  // /admin/account, where Payload draws nothing around the fields. Found by the last check of this round: the role came back.
  it.each([
    ['role', { role: 'admin' }],
    ['email', { email: `right-${crypto.randomUUID()}@test.invalid` }],
    ['name', { name: 'Right Name' }],
  ])("one's own account page from before an Admin changed the %s is refused too, and what was typed can still be saved", async (_, change) => {
    const self = await staffBrowser(payload, 'adviser')
    const page = await openStaffPage(payload, self, 'users', self.id, { account: true })
    try {
      expect((await one.send('PATCH', `/users/${self.id}`, change)).status).toBe(200)
      const before = await rowOf(self.id)
      await page.type('name', 'Typed Name')
      await page.save()
      expect(await rowOf(self.id)).toEqual(before)
      expect(page.sent.at(-1)?.status).toBe(409)
      expect(page.words()).toMatch(WORDS[0])
      expect(page.buttons(/^save$/i)[0].disabled).toBe(false)
    } finally {
      await page.close()
    }
  })

  it("one's own account page saves twice in a row when nobody changed anything", async () => {
    const self = await staffBrowser(payload, 'adviser')
    const page = await openStaffPage(payload, self, 'users', self.id, { account: true })
    try {
      for (const name of ['First Name', 'Second Name']) {
        await page.type('name', name)
        await page.save()
        expect((await rowOf(self.id)).name).toBe(name)
      }
      expect(page.sent.map((s) => s.status), page.words()).toEqual([200, 200])
      expect(page.sent[1].body).toMatchObject({ openedVersion: expect.stringContaining('First Name') })
    } finally {
      await page.close()
    }
  })

  // green on the base
  it('a page that is still right saves, also when the person signed in since', async () => {
    const { id, email } = await newStaff(payload, 'sales')
    const page = await openStaffPage(payload, one, 'users', id as string)
    try {
      expect((await payload.login({ collection: 'users', data: { email, password: 'not-a-real-password-1' } })).user?.id).toBe(id)
      await page.type('name', 'New Name')
      await page.save()
      expect(page.sent.map((s) => s.status), page.words()).toEqual([200])
      expect((await rowOf(id as string)).name).toBe('New Name')
    } finally {
      await page.close()
    }
  })
})
