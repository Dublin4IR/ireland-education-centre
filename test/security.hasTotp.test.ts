import type { Config, Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { api } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, SECRET } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: () => undefined })) // no emails here

// `hasTotp` says whether a staff member has set up 2-step. payload-totp's access rules and screens go by it, so a wrong answer
// would either lock staff out or let them past the forced setup.

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())

describe('who reads hasTotp', () => {
  type Seen = { status: number; body: Record<string, never> & { [key: string]: unknown } }
  let admin: Awaited<ReturnType<typeof staffBrowser>>
  let person: Awaited<ReturnType<typeof newStaff>>
  let browser = new Browser()
  beforeAll(async () => {
    admin = await staffBrowser(payload, 'admin')
    person = await newStaff(payload, 'editor')
  })

  // Every place the person themselves, an Admin, a visitor and our own server code can read it.
  const everywhere = async (login: Seen) => {
    const own = `/users/${person.id}`
    const seen = {
      login,
      me: await browser.send('GET', '/users/me'),
      row: await browser.send('GET', own),
      asked: await browser.send('GET', `${own}?select[hasTotp]=true`),
      list: await browser.send('GET', '/users'),
      refresh: await browser.send('POST', '/users/refresh-token'),
      notAsked: await browser.send('GET', `${own}?select[name]=true`),
      byAdmin: await admin.send('GET', own),
      inAdminsList: await admin.send('GET', `/users?where[id][equals]=${person.id}`),
      savedByAdmin: await admin.send('PATCH', own, { name: 'New' }),
      byVisitor: await api('GET', own).then((r) => ({ status: r.status, body: r.json })),
    }
    // Asked for by name, the secret stays out as well.
    const asked = [
      await browser.send('GET', `${own}?showHiddenFields=true&select[totpSecret]=true&select[hasTotp]=true`),
      await admin.send('GET', `/users?showHiddenFields=true&limit=100`),
      await admin.send('GET', `/users?where[totpSecret][equals]=${SECRET}`),
    ]
    expect(JSON.stringify([seen, asked])).not.toMatch(new RegExp(`${SECRET}|"totpSecret":`))

    const at = (answer: Seen, ...path: string[]) => {
      expect(answer.status).toBe(200)
      return path.reduce((value, key) => (value as Record<string, unknown>)[key], answer.body as unknown)
    }
    const server = { collection: 'users' as const, id: person.id }
    expect(at(seen.byAdmin, 'id')).toBe(person.id)
    expect(at(seen.inAdminsList, 'docs', '0', 'id')).toBe(person.id)
    expect(at(seen.savedByAdmin, 'doc', 'id')).toBe(person.id)
    expect(at(seen.notAsked, 'id')).toBe(person.id)
    expect(seen.byVisitor.status).toBe(403)
    return {
      own: [at(seen.login, 'user', 'hasTotp'), at(seen.me, 'user', 'hasTotp'), at(seen.row, 'hasTotp'), at(seen.asked, 'hasTotp'), at(seen.list, 'docs', '0', 'hasTotp'), at(seen.refresh, 'user', 'hasTotp')],
      others: [at(seen.byAdmin, 'hasTotp'), at(seen.inAdminsList, 'docs', '0', 'hasTotp'), at(seen.savedByAdmin, 'doc', 'hasTotp'), at(seen.notAsked, 'hasTotp')],
      server: [
        (await payload.findByID(server)).hasTotp,
        (await payload.findByID({ ...server, select: { hasTotp: true } })).hasTotp,
        (await payload.find({ collection: 'users', where: { id: { equals: person.id } } })).docs[0].hasTotp,
        (await payload.update({ ...server, data: { name: 'Newer' } })).hasTotp,
      ],
    }
  }
  const all = (value: boolean) => ({ own: Array(6).fill(value), others: Array(4).fill(undefined), server: Array(4).fill(value) })
  const forced = async () => (await browser.send('PATCH', `/users/${person.id}`, { name: 'Mine' })).status

  it('false before setup, true after it, false after a reset; other people never see it, and nobody sees the secret', async () => {
    const before = (await browser.login(person.email)) as Seen
    expect(await everywhere(before)).toEqual(all(false))
    expect(await forced(), 'without 2-step nothing but setup').toBe(403)

    expect((await browser.enrol(person.email)).body).toEqual({ ok: true })
    // Signed in again with the password only: true already in the answer, and a code is owed.
    const again = new Browser()
    const after = (await again.login(person.email)) as Seen
    expect((await again.send('GET', `/users/${person.id}`)).status).toBe(403)
    expect(await everywhere(after)).toEqual(all(true))
    expect(await forced()).toBe(200)

    const { status, body } = await admin.send('POST', `/users/${person.id}/reset-2fa`, {})
    expect(status).toBe(200)
    browser = new Browser() // without the old 2-step cookie, which counts for a sign-in in the same second
    const reset = (await browser.login(person.email, body.password)) as Seen
    expect(await everywhere(reset)).toEqual(all(false))
    expect(await forced(), 'setup is forced again').toBe(403)
  })

  it('a staff member filled in through another document: only for that person', async () => {
    const editor = await staffBrowser(payload, 'editor')
    const lock = await editor.send('POST', '/payload-locked-documents?depth=2', { globalSlug: 'site-settings', user: { relationTo: 'users', value: editor.id } })
    expect(lock.body.doc.user.value).toMatchObject({ id: editor.id, hasTotp: true })
    const other = await admin.send('GET', `/payload-locked-documents/${lock.body.doc.id}?depth=2`)
    expect(other.body.user.value.id).toBe(editor.id)
    expect(other.body.user.value).not.toHaveProperty('hasTotp')
    expect(JSON.stringify([lock, other])).not.toMatch(new RegExp(`${SECRET}|"totpSecret":`))
  })
})

// After an upgrade of payload-totp the field could have another name. Then the plugin's own hook, which takes a second
// database connection, would quietly be back.
describe('the app starts only when payload-totp still has the field', () => {
  const startWith = async (change: (config: Config) => void) => {
    vi.resetModules()
    vi.doMock('payload-totp', async (original) => {
      const real = await original<typeof import('payload-totp')>()
      const payloadTotp: typeof real.payloadTotp = (options) => (config) => {
        const made = real.payloadTotp(options)(config)
        change(made)
        return made
      }
      return { ...real, payloadTotp }
    })
    try {
      return await (await import('../src/payload.config')).default
    } finally {
      vi.doUnmock('payload-totp')
      vi.resetModules()
    }
  }
  const users = (config: Config) => config.collections!.find((c) => c.slug === 'users')!

  it('starts with it', async () => {
    const change = vi.fn()
    expect((await startWith(change)).collections.some((c) => c.slug === 'users')).toBe(true)
    expect(change).toHaveBeenCalledOnce() // so the case below really changes what the app starts with
  })

  it('refuses to start without it', async () => {
    const change = (config: Config) => {
      const { fields } = users(config)
      users(config).fields = fields.filter((f) => !('name' in f && f.name === 'hasTotp'))
      expect(users(config).fields).toHaveLength(fields.length - 1)
    }
    await expect(startWith(change)).rejects.toThrow(/hasTotp/)
  })
})
