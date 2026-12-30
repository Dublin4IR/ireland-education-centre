import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { newEmail, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { raw } from './documents.helpers'
import { newStaff, payloadInstance } from './helpers'
import { Browser, code, PASSWORD, SECRET } from './http'
import { actions, atTheWrite, identity, logged, NEW, OFF, oldKindOfHash, query, refusedOn, resetLink, stored, tries, withoutLog } from './staffAccount.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))

// Staff account: a 2-step reset and a return to work bring a new password, one's own password and email need the present one,
// and what an Admin does to a colleague is logged. Hostile input, races and leaks: security.staffAccount.test.ts.

let payload: Payload
let boss: Awaited<ReturnType<typeof staffBrowser>>
let q: ReturnType<typeof query>
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // each browser has its own address, so the sign-in limit of one address stays out of the way
  q = query(payload)
  boss = await staffBrowser(payload, 'admin')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})

const patch = (by: Browser, id: string, data: object) => by.send('PATCH', `/users/${id}`, data)
const byBoss = (id: string, data: object) => patch(boss, id, data)
const reset = (id: string) => boss.send('POST', `/users/${id}/reset-2fa`)
const login = async (email: string, password?: string) => (await new Browser().login(email, password)).status
const useLink = async (token: string, password = 'from-the-link-password') => (await new Browser().send('POST', '/users/reset-password', { token, password })).status

describe('K1 a 2-step reset gives a new password', () => {
  it('the answer holds it once; the old password, link, sessions and phone are over, and the new one starts the setup', async () => {
    const theirs = await staffBrowser(payload, 'adviser')
    const link = await resetLink(payload, 'users', theirs.email)
    const res = await boss.fetch('POST', `/users/${theirs.id}/reset-2fa`)
    const body = await res.json()
    expect(res.status).toBe(200)
    expect(body).toEqual({ message: expect.any(String), password: expect.stringMatching(/^\S{16}$/) })
    expect(res.headers.get('cache-control')).toBe('no-store')

    expect(await stored(payload, theirs.id)).toMatchObject({ totp_secret: null, sessions: 0, reset_password_token: null })
    expect(await theirs.strategy()).toBeNull()
    expect(await login(theirs.email)).toBe(401)
    expect(await useLink(link)).toBe(403)

    const fresh = new Browser()
    expect((await fresh.login(theirs.email, body.password)).status).toBe(200)
    expect(await fresh.strategy()).toBe('local-jwt')
    expect((await patch(fresh, theirs.id, { name: 'Before the setup' })).status, 'nothing but the setup').toBe(403)
  })

  it('takes an id in capitals, for somebody without 2-step too', async () => {
    const u = await newStaff(payload, 'sales')
    const { status, body } = await reset(u.id.toUpperCase())
    expect(status).toBe(200)
    expect([await login(u.email), await login(u.email, body.password)]).toEqual([401, 200])
  })

  it('all or nothing: when the log cannot be written, the code, the password, the link and the sessions stay', async () => {
    const theirs = await staffBrowser(payload, 'adviser')
    await resetLink(payload, 'users', theirs.email)
    const before = await identity(payload, theirs.id)
    await withoutLog(payload, async () => {
      const { status, body } = await reset(theirs.id)
      expect(status).toBe(500)
      expect(body).not.toHaveProperty('password')
    })
    expect(await identity(payload, theirs.id)).toEqual(before)
    expect(await logged(payload, theirs.id)).toEqual([])

    // One of the two rows can be written, the other cannot.
    for (const action of ['password', 'code']) {
      await q(`ALTER TABLE totp_reset_log ADD CONSTRAINT test_no_such_row CHECK (action <> '${action}') NOT VALID`)
      try {
        expect((await reset(theirs.id)).status, action).toBe(500)
      } finally {
        await q('ALTER TABLE totp_reset_log DROP CONSTRAINT test_no_such_row')
      }
      expect(await identity(payload, theirs.id), action).toEqual(before)
      expect(await logged(payload, theirs.id), action).toEqual([])
    }
  })
})

describe('K3 letting somebody back in needs a new password', () => {
  const gone = async () => {
    const theirs = await staffBrowser(payload, 'adviser')
    expect((await byBoss(theirs.id, OFF)).status).toBe(200)
    return theirs
  }

  it('refused without one, and the text says where to set it; then the new one works and 2-step starts again', async () => {
    const theirs = await gone()
    for (const off of [null, '']) {
      const res = await byBoss(theirs.id, { deactivatedAt: off })
      refusedOn('password', res, JSON.stringify(off))
      expect(JSON.stringify(res.body)).toContain('Change Password')
    }
    expect((await stored(payload, theirs.id)).deactivated_at).not.toBeNull()

    expect((await byBoss(theirs.id, { deactivatedAt: null, password: NEW })).status).toBe(200)
    expect(await stored(payload, theirs.id)).toMatchObject({ deactivated_at: null, totp_secret: null, sessions: 0 })
    expect(await theirs.strategy()).toBeNull()
    expect(await login(theirs.email)).toBe(401)
    const fresh = new Browser()
    expect((await fresh.login(theirs.email, NEW)).status).toBe(200)
    expect(await fresh.strategy()).toBe('local-jwt')
  })

  it('refused with the old password typed again, and with one that is too short', async () => {
    const theirs = await gone()
    for (const password of [PASSWORD, 'elevenchars', '']) {
      refusedOn('password', await byBoss(theirs.id, { deactivatedAt: null, password }), password)
      expect((await stored(payload, theirs.id)).deactivated_at, password).not.toBeNull()
    }
    expect(await login(theirs.email)).toBe(401)
  })

  it('a password set while they were away does not count: the save that lets them in must bring one', async () => {
    const theirs = await gone()
    expect((await byBoss(theirs.id, { password: NEW })).status).toBe(200)
    refusedOn('password', await byBoss(theirs.id, { deactivatedAt: null }))
    refusedOn('password', await byBoss(theirs.id, { deactivatedAt: null, password: NEW }), 'the present one again')
    expect(await login(theirs.email, NEW)).toBe(401)
  })

  it('the same through GraphQL and for an id in capitals', async () => {
    const theirs = await gone()
    const { errors } = await boss.graphql(`mutation { updateUser(id: "${theirs.id}", data: { deactivatedAt: null }) { id } }`)
    expect(JSON.stringify(errors ?? [])).toContain('password')
    refusedOn('password', await byBoss(theirs.id.toUpperCase(), { deactivatedAt: null }))
    expect((await stored(payload, theirs.id)).deactivated_at).not.toBeNull()
  })

  it('saves of somebody who stays away, or is not away, need none', async () => {
    const theirs = await gone()
    expect((await byBoss(theirs.id, { name: 'Still away' })).status).toBe(200)
    expect((await byBoss(theirs.id, { name: 'Still away', ...OFF })).status).toBe(200)
    const here = await newStaff(payload, 'editor')
    expect((await byBoss(here.id, { name: 'Here', deactivatedAt: null })).status).toBe(200)
    expect([await login(theirs.email), await login(here.email)]).toEqual([401, 200])
  })
})

// The login does not say that it is locked, so both would think that the new password is wrong.
it.each<[string, number, (id: string) => Promise<string>]>([
  ['a 2-step reset', 5, async (id) => (await reset(id)).body.password],
  ['a new password from an Admin', 20, async (id) => (await byBoss(id, { password: NEW }), NEW)],
  ['a return to work', 20, async (id) => (await byBoss(id, OFF), await byBoss(id, { deactivatedAt: null, password: NEW }), NEW)],
])('K3 %s ends a lock, so the new password works at once', async (_, count, change) => {
  const theirs = await staffBrowser(payload, 'editor')
  const lock = () => q(`UPDATE users SET login_attempts = $2, lock_until = now() + interval '10 minutes' WHERE id = $1`, [theirs.id, count]) // wrong codes or wrong passwords
  await lock()
  expect(await login(theirs.email, await change(theirs.id))).toBe(200)
  await lock()
  expect((await byBoss(theirs.id, { name: 'Another name' })).status).toBe(200)
  expect(await tries(payload, 'users', theirs.id), 'a save without a password').toBe(count)
})

describe('K4 what an Admin does to a colleague is logged', () => {
  const log = (id: string) => logged(payload, id)

  it('a 2-step reset writes code and password', async () => {
    const u = await newStaff(payload, 'adviser')
    expect((await reset(u.id)).status).toBe(200)
    expect(await actions(payload, u.id)).toEqual(['code', 'password'])
    expect((await log(u.id)).map((r) => r.by)).toEqual([boss.id, boss.id])
  })

  it('a new password, a new email, or both: one row for each', async () => {
    const u = await newStaff(payload, 'adviser')
    const email = newEmail()
    expect((await byBoss(u.id, { password: NEW })).status).toBe(200)
    expect(await log(u.id)).toEqual([{ by: boss.id, action: 'password' }])
    expect((await byBoss(u.id.toUpperCase(), { email })).status).toBe(200)
    expect((await log(u.id)).map((r) => r.action)).toEqual(['password', 'email'])
    expect((await byBoss(u.id, { email: newEmail(), password: PASSWORD, name: 'All at once' })).status).toBe(200)
    expect(await actions(payload, u.id)).toEqual(['email', 'email', 'password', 'password'])
    const { data } = await boss.graphql(`mutation { updateUser(id: "${u.id}", data: { password: "${NEW}" }) { id } }`)
    expect(data?.updateUser, 'GraphQL').toEqual({ id: u.id })
    expect(await actions(payload, u.id)).toEqual(['email', 'email', 'password', 'password', 'password'])
  })

  it('switching off writes code only for somebody who had 2-step; letting back in writes password', async () => {
    const [theirs, without] = [await staffBrowser(payload, 'editor'), await newStaff(payload, 'editor')]
    for (const id of [theirs.id, without.id]) expect((await byBoss(id, OFF)).status).toBe(200)
    expect(await log(theirs.id)).toEqual([{ by: boss.id, action: 'code' }])
    expect(await log(without.id)).toEqual([])
    expect((await byBoss(theirs.id, OFF)).status, 'off already').toBe(200)
    expect((await byBoss(theirs.id, { deactivatedAt: null, password: NEW })).status).toBe(200)
    expect((await log(theirs.id)).map((r) => r.action)).toEqual(['code', 'password'])
  })

  it('a save that changes none of the three writes nothing', async () => {
    const theirs = await staffBrowser(payload, 'editor')
    for (const data of [{ name: 'New name' }, { role: 'sales' }, { name: 'Again', email: theirs.email }, { email: ` ${theirs.email.toUpperCase()} ` }]) {
      expect((await byBoss(theirs.id, data)).status, JSON.stringify(data)).toBe(200)
    }
    expect(await log(theirs.id)).toEqual([])
  })

  it("one's own changes write nothing: password, email, and setting up 2-step", async () => {
    for (const role of ['admin', 'editor'] as const) {
      const me = await staffBrowser(payload, role)
      expect((await patch(me, me.id, { password: NEW, currentPassword: PASSWORD })).status).toBe(200)
      expect((await patch(me, me.id, { email: newEmail(), currentPassword: NEW })).status).toBe(200)
      expect(await log(me.id), role).toEqual([])
    }
  })

  it('our own server code without a user still changes a person, and names nobody', async () => {
    const u = await newStaff(payload, 'editor')
    await payload.update({ collection: 'users', id: u.id, data: { password: NEW, email: newEmail() } })
    expect(await log(u.id)).toEqual([])
    expect((await stored(payload, u.id)).email).not.toBe(u.email)
  })

  it('no row, no change', async () => {
    const [theirs, away] = [await staffBrowser(payload, 'editor'), await staffBrowser(payload, 'editor')]
    expect((await byBoss(away.id, OFF)).status).toBe(200)
    const before = [await identity(payload, theirs.id), await identity(payload, away.id)]
    await withoutLog(payload, async () => {
      for (const data of [{ password: NEW }, { email: newEmail() }, OFF]) expect((await byBoss(theirs.id, data)).status, JSON.stringify(data)).toBe(500)
      expect((await byBoss(away.id, { deactivatedAt: null, password: NEW })).status).toBe(500)
    })
    expect([await identity(payload, theirs.id), await identity(payload, away.id)]).toEqual(before)
  })

  it('the table takes the four words only, says code when none is given, and has no room for anything else', async () => {
    const id = crypto.randomUUID()
    await q('INSERT INTO totp_reset_log (user_id, reset_by) VALUES ($1, $1)', [id]) // what the code now live writes
    for (const action of ['password', 'email', 'code', 'created']) await q('INSERT INTO totp_reset_log (user_id, reset_by, action) VALUES ($1, $1, $2)', [id, action])
    expect((await log(id)).map((r) => r.action)).toEqual(['code', 'password', 'email', 'code', 'created'])
    for (const action of ['role', '', 'Password', 'Created', 'create', null]) {
      await expect(q('INSERT INTO totp_reset_log (user_id, reset_by, action) VALUES ($1, $1, $2)', [id, action]), String(action)).rejects.toMatchObject({ code: action === null ? '23502' : '23514' })
    }
    const columns = await q(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'totp_reset_log'`)
    expect(columns.map((c) => c.column_name).sort()).toEqual(['action', 'at', 'id', 'reset_by', 'user_id'])
  })
})

describe('L7 making a person is logged', () => {
  const people = async (email: string) => q('SELECT id FROM users WHERE email = $1', [email])
  const make = (by: Browser, email: string, more: object = {}) => by.send('POST', '/users', { name: 'New', role: 'editor', email, password: PASSWORD, ...more })

  it('one row, created, by the Admin who did it, for every role, over REST and GraphQL', async () => {
    for (const role of ['admin', 'editor', 'sales']) {
      const made = await make(boss, newEmail(), { role })
      expect(made.status).toBe(201)
      expect(await logged(payload, made.body.doc.id), role).toEqual([{ by: boss.id, action: 'created' }])
    }
    const { data } = await boss.graphql(`mutation { createUser(data: { name: "New", role: editor, email: "${newEmail()}", password: "${PASSWORD}" }) { id } }`)
    expect(await logged(payload, (data!.createUser as { id: string }).id), 'GraphQL').toEqual([{ by: boss.id, action: 'created' }])
  })

  it('later changes add their own rows after it', async () => {
    const { body } = await make(boss, newEmail())
    expect((await byBoss(body.doc.id, { password: NEW })).status).toBe(200)
    expect((await logged(payload, body.doc.id)).map((r) => r.action)).toEqual(['created', 'password'])
  })

  it('no row, no person: when the log cannot be written nobody is made', async () => {
    const [gone, refused] = [newEmail(), newEmail()]
    await withoutLog(payload, async () => expect((await make(boss, gone)).status).toBe(500))
    await q(`ALTER TABLE totp_reset_log ADD CONSTRAINT test_no_such_row CHECK (action <> 'created') NOT VALID`)
    try {
      expect((await make(boss, refused)).status).toBe(500)
    } finally {
      await q('ALTER TABLE totp_reset_log DROP CONSTRAINT test_no_such_row')
    }
    expect([await people(gone), await people(refused)]).toEqual([[], []])
    expect((await make(boss, gone)).status, 'the address is still free').toBe(201)
  })

  it('no person, no row: a refused one leaves nothing in the log', async () => {
    const count = async () => (await q('SELECT count(*)::int AS n FROM totp_reset_log'))[0].n
    const [before, taken] = [await count(), boss.email]
    refusedOn('email', await make(boss, taken))
    refusedOn('password', await make(boss, newEmail(), { password: 'elevenchars' }))
    refusedOn('role', await make(boss, newEmail(), { role: 'boss' }))
    expect(await count()).toBe(before)
  })

  it('our own server code without a user makes a person and names nobody', async () => {
    expect(await logged(payload, String((await newStaff(payload, 'editor')).id))).toEqual([])
  })
})

describe("K5 one's own password or email needs the current password", () => {
  const signinRows = async (id: string) => (await q('SELECT count(*)::int AS n FROM signin_log WHERE user_id = $1', [id]))[0].n as number

  it('with the right one the password changes: this session stays, the others end, no sign-in is logged', async () => {
    const me = await staffBrowser(payload, 'editor')
    const other = new Browser()
    await other.login(me.email)
    const before = await signinRows(me.id)
    expect((await patch(me, me.id, { password: NEW, currentPassword: PASSWORD })).status).toBe(200)
    expect(await signinRows(me.id)).toBe(before)
    expect(await me.strategy()).toBe('totp')
    expect((await stored(payload, me.id)).sessions).toBe(1)
    expect([await login(me.email), await login(me.email, NEW)]).toEqual([401, 200])
  })

  it('with the right one the email changes, together with a name and for an id in capitals', async () => {
    const me = await staffBrowser(payload, 'admin')
    const email = newEmail()
    const { sessions } = await stored(payload, me.id)
    expect((await patch(me, me.id.toUpperCase(), { name: 'Moved', email, currentPassword: PASSWORD })).status).toBe(200)
    expect(await stored(payload, me.id)).toMatchObject({ email, name: 'Moved', sessions })
    expect([await login(me.email), await login(email)]).toEqual([401, 200])
  })

  it('the way the admin screen sends it, a form with the fields in _payload', async () => {
    const me = await staffBrowser(payload, 'editor')
    const save = (fields: object) => {
      const form = new FormData()
      form.append('_payload', JSON.stringify({ name: 'Me', email: me.email, ...fields }))
      return raw(me, 'PATCH', `/users/${me.id}`, form, { 'x-vercel-forwarded-for': me.address })
    }
    expect((await save({})).status, 'the name only').toBe(200)
    const refused = await save({ password: NEW })
    refusedOn('currentPassword', { status: refused.status, body: refused.json })
    expect((await save({ password: NEW, currentPassword: PASSWORD })).status).toBe(200)
    expect(await login(me.email, NEW)).toBe(200)
  })

  it('other changes need nothing, also with the unchanged email beside them, in any letter case', async () => {
    const me = await staffBrowser(payload, 'sales')
    for (const data of [{ name: 'A' }, { name: 'B', email: me.email }, { name: 'C', email: ` ${me.email.toUpperCase()} ` }]) {
      expect((await patch(me, me.id, data)).status, JSON.stringify(data)).toBe(200)
    }
    expect(await stored(payload, me.id)).toMatchObject({ name: 'C', email: me.email })
    expect(await tries(payload, 'users', me.id)).toBe(0)
  })

  it('an Admin changes a colleague without any current password', async () => {
    const [u, email] = [await newStaff(payload, 'editor'), newEmail()]
    expect((await byBoss(u.id, { password: NEW, email })).status).toBe(200)
    expect(await login(email, NEW)).toBe(200)
  })

  it('a password stored by an older Payload counts as right too', async () => {
    const me = await staffBrowser(payload, 'editor')
    await oldKindOfHash(payload, 'users', me.id, PASSWORD)
    expect((await patch(me, me.id, { password: NEW, currentPassword: PASSWORD })).status).toBe(200)
    expect(await login(me.email, NEW)).toBe(200)
  })

  it('a right one gives its own try back and leaves the earlier wrong ones counted, also when the save then fails', async () => {
    const [me, taken] = [await staffBrowser(payload, 'editor'), await newStaff(payload, 'editor')]
    for (let i = 0; i < 3; i++) refusedOn('currentPassword', await patch(me, me.id, { email: newEmail(), currentPassword: 'wrong-password-9' }))
    expect(await tries(payload, 'users', me.id)).toBe(3)
    expect((await patch(me, me.id, { email: newEmail(), currentPassword: PASSWORD })).status).toBe(200)
    expect(await tries(payload, 'users', me.id)).toBe(3)
    refusedOn('email', await patch(me, me.id, { email: taken.email, currentPassword: PASSWORD }))
    expect(await tries(payload, 'users', me.id), 'the address was taken').toBe(3)
  })
})

describe('K8 a reset link ends with the address it was sent to', () => {
  it.each(['an Admin', 'the person', 'GraphQL', 'our own code'])('changed by %s', async (who) => {
    const me = await staffBrowser(payload, 'editor')
    const link = await resetLink(payload, 'users', me.email)
    const email = newEmail()
    if (who === 'an Admin') expect((await byBoss(me.id, { email })).status).toBe(200)
    if (who === 'the person') expect((await patch(me, me.id, { email, currentPassword: PASSWORD })).status).toBe(200)
    if (who === 'GraphQL') await boss.graphql(`mutation { updateUser(id: "${me.id}", data: { email: "${email}" }) { id } }`)
    if (who === 'our own code') await payload.update({ collection: 'users', id: me.id, data: { email } })
    expect((await stored(payload, me.id)).email).toBe(email)
    expect(await useLink(link)).toBe(403)
    expect(await login(email)).toBe(200)
    expect(await useLink(await resetLink(payload, 'users', email)), 'a link asked for after it').toBe(200)
  })

  it('asked for while the change is being saved', async () => {
    const u = await newStaff(payload, 'editor')
    const email = newEmail()
    let link: Promise<string> | undefined
    await atTheWrite(payload, u.id, () => byBoss(u.id, { email }), () => (link = resetLink(payload, 'users', u.email)))
    expect((await stored(payload, u.id)).email).toBe(email)
    const token = await link!.catch(() => null)
    if (token) expect(await useLink(token)).toBe(403)
  })

  it('a save that leaves the address as it is keeps the link', async () => {
    const u = await newStaff(payload, 'editor')
    const link = await resetLink(payload, 'users', u.email)
    expect((await byBoss(u.id, { name: 'Same address', email: u.email.toUpperCase() })).status).toBe(200)
    expect(await useLink(link)).toBe(200)
  })
})

it('K9 an edit lock on a staff row stops neither a switch-off nor a new role', async () => {
  const other = await newStaff(payload, 'sales')
  for (const [data, after] of [[OFF, { deactivated_at: expect.any(Date) }], [{ role: 'sales' }, { role: 'sales' }]] as const) {
    const u = await newStaff(payload, 'editor')
    // Straight into the tables: how a lock gets there is another matter (and Payload may refuse to make one).
    const [{ id: lock }] = await q(`INSERT INTO payload_locked_documents (updated_at, created_at) VALUES ('2099-01-01', now()) RETURNING id`)
    await q(`INSERT INTO payload_locked_documents_rels (parent_id, path, users_id) VALUES ($1, 'document', $2), ($1, 'user', $3)`, [lock, u.id, other.id])
    expect((await byBoss(u.id, data)).status, JSON.stringify(data)).toBe(200)
    expect(await stored(payload, u.id)).toMatchObject(after)
  }
})

it('as before: a person made by an Admin signs in and sets up 2-step with no question about a current password', async () => {
  const email = newEmail()
  const made = await boss.send('POST', '/users', { name: 'New', role: 'editor', email, password: PASSWORD })
  expect(made.status).toBe(201)
  const b = new Browser()
  await b.login(email)
  expect((await b.send('POST', '/setup-totp', { secret: SECRET, token: code() })).body).toEqual({ ok: true })
  const link = await resetLink(payload, 'users', email)
  expect(await useLink(link, NEW)).toBe(200)
  expect(await login(email, NEW)).toBe(200)
})
