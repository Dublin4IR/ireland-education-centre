import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { staffBrowser } from './applications.helpers'
import { payloadInstance, staff } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Saving or restoring a settings screen takes a lock on its table. Somebody who may not do it is refused before that, or a
// stranger could make every Admin wait. Shown by holding the lock elsewhere: who asks for it cannot be answered.
const ROLES = ['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const
const GLOBALS = ['site-settings', 'retention-settings'] as const
let payload: Payload
let admin: Browser
const others: [string, Browser][] = [['a visitor', new Browser()]]
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  for (const role of ROLES) others.push([role, await staffBrowser(payload, role)])
  for (const role of ['admin', 'editor'] as const) {
    const halfway = await staffBrowser(payload, role)
    halfway.jar.clear()
    expect((await halfway.login(halfway.email)).status).toBe(200)
    others.push([`${role} with the password only`, halfway])
  }
  for (const kind of ['student', 'company']) {
    const { cookie } = await signedIn(payload, { kind })
    const b = new Browser()
    b.jar.set(cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1))
    others.push([kind, b])
  }
  admin = await staffBrowser(payload, 'admin')
})
afterAll(() => payload.destroy())

const WAITED = 'waited'
const soon = <T>(work: Promise<T>) => Promise.race([work, new Promise<typeof WAITED>((resolve) => setTimeout(resolve, 2000, WAITED))])

describe.each(GLOBALS)('%s', (slug) => {
  const table = slug.replace('-', '_')
  // Runs `act` while another connection holds the table; whatever still waits then is let go and awaited.
  const whileLocked = async (act: (ask: <T>(work: Promise<T>) => Promise<T | typeof WAITED>) => Promise<void>) => {
    const c = await payload.db.pool.connect()
    const asked: Promise<unknown>[] = []
    try {
      await c.query(`BEGIN; LOCK TABLE ${table} IN SHARE ROW EXCLUSIVE MODE`)
      await act((work) => {
        asked.push(work.catch(() => null))
        return soon(work)
      })
    } finally {
      await c.query('ROLLBACK')
      c.release()
      await Promise.all(asked)
    }
  }
  const version = async () => {
    await payload.updateGlobal({ slug, data: {} })
    return (await payload.findGlobalVersions({ slug, limit: 1, sort: '-createdAt' })).docs[0].id
  }

  it('refuses a save and a restore by anybody but an Admin with 2-step without waiting for the lock', async () => {
    const id = await version()
    await whileLocked(async (ask) => {
      for (const [who, browser] of others) {
        for (const path of [`/globals/${slug}`, `/globals/${slug}/versions/${id}`]) {
          const res = await ask(browser.send('POST', path, {}))
          expect(res === WAITED ? WAITED : res.status, `${who}: ${path}`).toBe(403)
        }
      }
    })
  })

  it('GraphQL and our own code with a user are refused as early', async () => {
    const id = await version()
    const periods = 'tier1Months: 12, tier2Months: 72, leadsMonths: 12, unconfirmedAccountDays: 30, signinLogMonths: 12, dormantAccountMonths: 24, dormantWarningDays: 30, emptyCompanyMonths: 12'
    const save = slug === 'site-settings' ? 'updateSiteSetting(data: {})' : `updateRetentionSetting(data: { ${periods} })`
    const editor = await createLocalReq({ user: staff(crypto.randomUUID(), 'editor') as never }, payload)
    await whileLocked(async (ask) => {
      const res = await ask(new Browser().graphql(`mutation { ${save} { updatedAt } }`))
      expect(JSON.stringify(res)).toContain('not allowed')
      const saved = await ask(payload.updateGlobal({ slug, data: {}, overrideAccess: false, req: editor }).catch((error: { status: number }) => error.status))
      expect(saved).toBe(403)
      const restored = await ask(payload.restoreGlobalVersion({ slug, id, overrideAccess: false, user: staff(crypto.randomUUID(), 'admin', false) }).catch((error: { status: number }) => error.status))
      expect(restored).toBe(403)
    })
  })

  it('an Admin with 2-step still waits for the lock, then saves and restores; so does our own server code', async () => {
    const id = await version()
    const work: [string, () => Promise<unknown>][] = [
      ['save', async () => (await admin.send('POST', `/globals/${slug}`, {})).status],
      ['restore', async () => (await admin.send('POST', `/globals/${slug}/versions/${id}`)).status],
      ['our own code', () => payload.updateGlobal({ slug, data: {} }).then(() => 200)],
    ]
    for (const [what, act] of work) {
      let answer: Promise<unknown> | undefined
      await whileLocked(async (ask) => expect(await ask((answer = act())), what).toBe(WAITED))
      expect(await answer, what).toBe(200)
    }
  })
})
