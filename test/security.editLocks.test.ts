import { handleFormStateLocking } from '@payloadcms/ui/utilities/handleFormStateLocking'
import { createLocalReq, type Payload, type Where } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { newAccount, PASSWORD } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { publish } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser } from './http'
import { enrolled, session } from './totp.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// Edit locks: Payload shows who has a document open, and refuses the save of anybody else for 5 minutes. The server says who
// holds a lock and since when, never the request. (Staff rows take no locks at all: that is tested with the staff rules.)

const LOCKS = '/payload-locked-documents'
const FAR = '2099-01-01T00:00:00.000Z'
const ROLES = ['admin', 'adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const

let payload: Payload
type Staff = Awaited<ReturnType<typeof staffBrowser>>
let admin: Staff
let editor: Staff
let victim: string
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  admin = await staffBrowser(payload, 'admin')
  editor = await staffBrowser(payload, 'editor')
  victim = String((await newStaff(payload, 'sales')).id)
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})

const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
type Row = { id: string; holder: string; created: Date; updated: Date }
const locksOn = (partner: string): Promise<Row[]> =>
  q(`SELECT l.id, u.users_id AS holder, l.created_at AS created, l.updated_at AS updated FROM payload_locked_documents l
     JOIN payload_locked_documents_rels d ON d.parent_id = l.id AND d.path = 'document' AND d.partners_id = $1
     LEFT JOIN payload_locked_documents_rels u ON u.parent_id = l.id AND u.path = 'user'`, [partner])
const newPartner = async () => (await publish(payload, 'partners')).id
const on = (partner: string) => ({ document: { relationTo: 'partners', value: partner } })
const heldBy = (id: string) => ({ user: { relationTo: 'users', value: id } })
const planted = () => ({ ...heldBy(victim), createdAt: FAR, updatedAt: FAR })

// One lock on this partner, held by `holder`, with the time of the server.
const fair = async (partner: string, holder: string, since: number, label = 'the lock') => {
  const rows = await locksOn(partner)
  expect(rows, label).toHaveLength(1)
  const [{ created, updated }] = rows
  expect(rows[0].holder, `${label}: who`).toBe(holder)
  for (const at of [created, updated]) {
    expect(at.getTime(), `${label}: when`).toBeGreaterThanOrEqual(since - 1_000)
    expect(at.getTime(), `${label}: when`).toBeLessThanOrEqual(Date.now() + 1_000)
  }
  return rows[0]
}

describe('C5 the server says who holds a lock, and since when', () => {
  it.each(ROLES)('%s: a planted holder and date are ignored, on create and on update', async (role) => {
    const [me, partner, since] = [await staffBrowser(payload, role), await newPartner(), Date.now()]
    const made = await me.send('POST', LOCKS, { ...on(partner), ...planted() })
    expect(made.status).toBe(201)
    const { id } = await fair(partner, String(me.id), since, 'created')

    for (const [label, change] of Object.entries({ 'all three': planted(), 'only the dates': { createdAt: FAR, updatedAt: FAR }, 'only the holder': heldBy(victim) })) {
      expect((await me.send('PATCH', `${LOCKS}/${id}`, change)).status, label).toBe(200)
      await fair(partner, String(me.id), since, `updated, ${label}`)
    }
    expect((await me.send('PATCH', `${LOCKS}?where[id][equals]=${id}`, planted())).status).toBe(200)
    await fair(partner, String(me.id), since, 'updated, many at once')
  })

  it('a date in the past is ignored too, so nobody can end the lock of a colleague by it', async () => {
    const [partner, since] = [await newPartner(), Date.now()]
    const past = { createdAt: '2001-01-01T00:00:00.000Z', updatedAt: '2001-01-01T00:00:00.000Z' }
    expect((await editor.send('POST', LOCKS, { ...on(partner), ...heldBy(editor.id), ...past })).status).toBe(201)
    const { id } = await fair(partner, editor.id, since, 'created')
    expect((await admin.send('PATCH', `${LOCKS}/${id}`, { ...heldBy(editor.id), ...past })).status).toBe(200)
    await fair(partner, admin.id, since, 'updated')
  })

  it('whatever is sent as the holder, it is the caller; also with ?select=, and over GraphQL', async () => {
    const student = String((await newAccount(payload)).id)
    const values = [undefined, null, 'x', victim, [], {}, { relationTo: 'accounts', value: student }, { relationTo: 'users', value: crypto.randomUUID() }, { relationTo: 'users', value: { id: victim } }]
    for (const user of values) {
      const [label, partner, since] = [JSON.stringify(user) ?? 'none', await newPartner(), Date.now()]
      expect((await editor.send('POST', `${LOCKS}?select[globalSlug]=true`, { ...on(partner), user, updatedAt: FAR })).status, label).toBe(201)
      const { id } = await fair(partner, editor.id, since, label)
      expect((await admin.send('PATCH', `${LOCKS}/${id}?select[globalSlug]=true`, { user, updatedAt: FAR })).status, label).toBe(200)
      await fair(partner, admin.id, since, `${label}, on update`)
    }

    const [partner, since] = [await newPartner(), Date.now()]
    const data = `user: { relationTo: users, value: "${victim}" }, createdAt: "${FAR}", updatedAt: "${FAR}"`
    const made = await editor.graphql(`mutation { createPayloadLockedDocument(data: { document: { relationTo: partners, value: "${partner}" }, ${data} }) { id } }`)
    expect(made.errors).toBeUndefined()
    const { id } = await fair(partner, editor.id, since, 'GraphQL create')
    expect((await editor.graphql(`mutation { updatePayloadLockedDocument(id: "${id}", data: { ${data} }) { id } }`)).errors).toBeUndefined()
    await fair(partner, editor.id, since, 'GraphQL update')
  })

  it('a planted lock ends after 5 minutes like any other', async () => {
    const partner = await newPartner()
    const save = () => admin.send('PATCH', `/partners/${partner}`, { name: 'New name' })
    expect((await editor.send('POST', LOCKS, { ...on(partner), ...planted() })).status).toBe(201)
    expect((await save()).status, 'just opened by a colleague').toBe(423)
    // Six minutes later. A date in 2099 is still in the future then.
    await q(`UPDATE payload_locked_documents SET updated_at = updated_at - interval '6 minutes' WHERE id = $1`, [(await locksOn(partner))[0].id])
    expect((await save()).status).toBe(200)
  })

  it('nobody without 2-step, no student and no visitor writes one', async () => {
    const student = new Browser()
    await student.send('POST', '/accounts/login', { email: (await newAccount(payload)).email, password: PASSWORD })
    const [partner, passwordOnly] = [await newPartner(), await session((await enrolled(payload)).email)]
    expect((await editor.send('POST', LOCKS, { ...on(partner), ...heldBy(editor.id) })).status).toBe(201)
    const [before] = await locksOn(partner)
    for (const [label, who] of Object.entries({ visitor: new Browser(), student, 'password only': passwordOnly })) {
      expect((await who.send('POST', LOCKS, { ...on(partner), ...planted() })).status, label).toBe(403)
      expect((await who.send('PATCH', `${LOCKS}/${before.id}`, planted())).status, label).toBe(403)
      expect((await who.send('DELETE', `${LOCKS}/${before.id}`)).status, label).toBe(403)
    }
    expect(await locksOn(partner)).toEqual([before])
  })
})

describe('C5 the edit screen still works', () => {
  // What /admin runs on the server when a document is opened and while it is edited (its server function "form-state").
  const opens = async (who: Staff, partner: string) => {
    const user = await payload.findByID({ collection: 'users', id: who.id })
    const req = await createLocalReq({ user: { ...user, collection: 'users', _strategy: 'totp' } as never }, payload)
    return handleFormStateLocking({ id: partner, collectionSlug: 'partners', req, updateLastEdited: true })
  }
  const holderOf = (state: Awaited<ReturnType<typeof opens>>) => (typeof state?.user === 'object' ? state.user?.id : state?.user)
  const save = (who: Staff, partner: string) => who.send('PATCH', `/partners/${partner}`, { name: `By ${who.email}` }).then((r) => r.status)

  it('open, a colleague sees who has it, take over, leave', async () => {
    const [partner, since] = [await newPartner(), Date.now()]
    expect(holderOf(await opens(editor, partner))).toBe(editor.id)
    const { id } = await fair(partner, editor.id, since, 'opened')
    expect(holderOf(await opens(admin, partner)), 'what the colleague sees').toBe(editor.id)
    expect(await save(admin, partner), 'the save of the colleague').toBe(423)

    // Payload's "Take over" button.
    const found = await admin.send('GET', `${LOCKS}?where[document.relationTo][equals]=partners&where[document.value][equals]=${partner}`)
    expect(found.body.docs.map((d: { id: string }) => d.id)).toEqual([id])
    expect((await admin.send('PATCH', `${LOCKS}/${id}`, heldBy(admin.id))).status).toBe(200)
    await fair(partner, admin.id, since, 'taken over')
    expect(holderOf(await opens(editor, partner))).toBe(admin.id)
    expect(await save(editor, partner), 'the save of the first one').toBe(423)

    // Leaving the page deletes the lock.
    expect((await admin.send('DELETE', `${LOCKS}/${id}`)).status).toBe(200)
    expect(await locksOn(partner)).toEqual([])
    expect(await save(editor, partner)).toBe(200)
  })

  it('your own lock does not stop your own save, and the save ends it', async () => {
    const partner = await newPartner()
    await opens(editor, partner)
    expect(await save(editor, partner)).toBe(200)
    expect(await locksOn(partner)).toEqual([])
  })
})

describe('C8 and B19 who has it open', () => {
  const nameOf = async (id: string) => (await q('SELECT name FROM users WHERE id = $1', [id]))[0].name as string
  // The two ways a screen of /admin asks: when it is opened (and for the lists), with the request; while somebody types, without it.
  const screens = async (me: Staff, where: Where) => {
    const user = { ...(await payload.findByID({ collection: 'users', id: me.id })), collection: 'users', _strategy: 'totp' } as never
    const ask = { collection: 'payload-locked-documents', depth: 1, overrideAccess: false, pagination: false, where } as const
    const answers = [await payload.find({ ...ask, req: await createLocalReq({ user }, payload) }), await payload.find({ ...ask, user })]
    return answers.map(({ docs }) => docs[0].user.value as unknown)
  }
  const lock = async (holder: string, on: { partner: string } | { global: string }) => {
    const at = 'partner' in on ? { document: { relationTo: 'partners', value: on.partner } } : { globalSlug: on.global }
    await payload.db.create({ collection: 'payload-locked-documents', data: { ...at, user: { relationTo: 'users', value: holder } } })
  }

  it.each(ROLES)('%s: the name and nothing more, only where they may change the entry; the API and the staff list stay as they were', async (role) => {
    const [me, partner] = [await staffBrowser(payload, role), await newPartner()]
    const [holder, name] = [editor.id, await nameOf(editor.id)]
    await lock(holder, { partner })
    await q(`DELETE FROM payload_locked_documents WHERE global_slug = 'site-settings'`)
    await lock(holder, { global: 'site-settings' })
    const where: Where = { and: [{ 'document.relationTo': { equals: 'partners' } }, { 'document.value': { equals: partner } }] }
    const named = { id: holder, email: name } // the window of Payload shows `email`
    for (const seen of await screens(me, where)) expect(seen).toEqual(role === 'admin' || role === 'editor' ? named : holder)
    for (const seen of await screens(me, { globalSlug: { equals: 'site-settings' } })) expect(seen).toEqual(role === 'admin' ? named : holder)
    await q(`DELETE FROM payload_locked_documents WHERE global_slug = 'site-settings'`)

    const find = `where[document.value][equals]=${partner}&where[document.relationTo][equals]=partners`
    for (const query of [find, `${find}&depth=0`, `${find}&depth=2`]) {
      const { body } = await me.send('GET', `${LOCKS}?${query}`)
      if (role === 'admin' && !query.includes('depth=0')) continue // an Admin reads staff anyway
      expect(body.docs[0].user.value, query).toBe(holder)
    }
    const other = await me.send('GET', `/users/${holder}`)
    expect(other.status).toBe(role === 'admin' ? 200 : 404)
    if (role !== 'admin') expect((await me.send('GET', '/users')).body.docs.map((d: { id: string }) => d.id)).toEqual([String(me.id)])

    // A save that the lock stops. Who may not save at all is refused before that, and hears of no lock.
    const save = await me.send('PATCH', `/partners/${partner}`, { name: 'x' })
    if (role === 'editor' || role === 'admin') {
      expect([save.status, save.body]).toEqual([423, { errors: [{ message: `Not saved, because ${name} has this open now. Copy what you typed. When they have saved and closed it, load this page again and put your text in.` }] }])
    } else {
      expect(save.status).toBe(403)
      expect(JSON.stringify(save.body)).not.toContain(name)
    }
  })

  it('a delete says it too', async () => {
    const draft = (await payload.create({ collection: 'guide-pages', draft: true, data: { title: 'T', slug: `t-${crypto.randomUUID()}` } as never })).id
    await payload.db.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'guide-pages', value: draft }, user: { relationTo: 'users', value: editor.id } } })
    const name = await nameOf(editor.id)
    const gone = await admin.send('DELETE', `/guide-pages/${draft}`)
    expect([gone.status, gone.body.errors[0].message]).toEqual([423, `Not deleted, because ${name} has this open now. Ask them to close it, then try again.`])
  })

  it('a student whose own row staff have open hears no name, and a visitor nothing of a lock', async () => {
    const account = await newAccount(payload)
    const student = new Browser()
    await student.send('POST', '/accounts/login', { email: account.email, password: PASSWORD })
    await payload.db.create({ collection: 'payload-locked-documents', data: { document: { relationTo: 'accounts', value: account.id }, user: { relationTo: 'users', value: editor.id } } })
    const save = await student.send('PATCH', `/accounts/${account.id}`, { name: 'New' })
    expect([save.status, save.body.errors[0].message]).toEqual([423, expect.stringMatching(/^Document with ID \S+ is currently locked by another user/)])
    const visitor = await new Browser().send('PATCH', `/accounts/${account.id}`, { name: 'New' })
    expect(visitor.status).toBe(403)
    expect(JSON.stringify(visitor.body)).not.toMatch(/has this open|locked/)
  })
})
