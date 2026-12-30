import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { api, newEmail } from './accounts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'
import { Browser, PASSWORD } from './http'

// The sign-in log screen (S5) over the real tables: what an Admin reads there, and that nobody else gets a row.
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('@payloadcms/next/templates', () => ({ DefaultTemplate: ({ children }: { children: unknown }) => children }))
vi.mock('@payloadcms/ui', () => ({ Gutter: ({ children }: { children: unknown }) => children }))
const { SignInLogView, SignInLogLink } = await import('../src/components/SignInLogView')

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(async () => {
  await q('DELETE FROM totp_reset_log')
  await payload.destroy()
})
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const ADMIN = staff(crypto.randomUUID(), 'admin')
const render = async (user: object | null, searchParams: object = {}) => {
  const props = { initPageResult: { req: { user, payload, i18n: {} }, permissions: {}, locale: undefined, visibleEntities: {} }, params: {}, searchParams }
  return renderToStaticMarkup((await SignInLogView(props as never)) as import('react').ReactNode)
}
// The rows of the two tables as lists of words.
const tables = (html: string) =>
  [...html.matchAll(/<tbody>(.*?)<\/tbody>/g)].map(([, body]) => [...body.matchAll(/<tr>(.*?)<\/tr>/g)].map(([, row]) => [...row.matchAll(/<td>(.*?)<\/td>/g)].map(([, cell]) => cell)))
const signIns = async (searchParams = {}) => tables(await render(ADMIN, searchParams))[0].map(([, who, what]) => [who, what])

describe('the sign-ins', () => {
  it('real tries show newest first: staff by email, others only as an account, and no typed address', async () => {
    const colleague = await newStaff(payload, 'sales')
    const student = await signedIn(payload)
    const company = await signedIn(payload, { kind: 'company' })
    const stranger = newEmail()
    await q('DELETE FROM signin_log')
    await new Browser().login(colleague.email)
    await new Browser().login(colleague.email, 'wrong-password-1')
    await new Browser().login(stranger, 'wrong-password-1')
    await api('POST', '/accounts/login', { email: student.email, password: 'wrong-password-1' })
    await api('POST', '/accounts/login', { email: company.email, password: PASSWORD })
    const all = [
      ['student or company account', 'Right'],
      ['student or company account', 'Wrong'],
      ['unknown email address', 'Wrong'],
      [colleague.email, 'Wrong'],
      [colleague.email, 'Right'],
    ]
    expect(await signIns()).toEqual(all)
    expect(await signIns({ wrong: '1' })).toEqual(all.filter(([, what]) => what === 'Wrong'))
    const html = await render(ADMIN)
    for (const hidden of [stranger, student.email, company.email, student.id, company.id, 'Test Student']) expect(html).not.toContain(hidden)
  })

  it('somebody who is gone shows as deleted', async () => {
    await q('DELETE FROM signin_log')
    await q('INSERT INTO signin_log (user_id, account_id, success) VALUES (gen_random_uuid(), NULL, true), (NULL, gen_random_uuid(), false)')
    expect(await signIns()).toEqual([['deleted', 'Wrong'], ['deleted', 'Right']])
  })

  it('shows the newest 200, of the wrong ones too, in Dublin time in summer and winter', async () => {
    await q('DELETE FROM signin_log')
    await q(`INSERT INTO signin_log (success, at) SELECT g % 2 = 0, '2026-01-01T10:00:00Z'::timestamptz + make_interval(mins => g) FROM generate_series(1, 500) g`)
    await q(`INSERT INTO signin_log (success, at) VALUES (false, '2026-07-01T10:00:00Z')`)
    const html = await render(ADMIN)
    const [rows] = tables(html)
    expect(rows).toHaveLength(200)
    expect(rows[0][0]).toBe('1 Jul 2026, 11:00:00')
    expect(rows[1][0]).toBe('1 Jan 2026, 18:20:00')
    expect(html).toContain('Irish time (Dublin)')
    expect(html).toMatch(/while a login is locked, a right password is listed as wrong too\. Wrong 2-step codes are not listed/)
    const wrong = await signIns({ wrong: '1' })
    expect(wrong).toHaveLength(200)
    expect(wrong.every(([, what]) => what === 'Wrong')).toBe(true)
  })

  it('a made-up filter is no filter, and an empty log says so', async () => {
    const all = await signIns()
    for (const wrong of ["1' OR 1=1 --", '<script>', '0']) expect(await signIns({ wrong })).toEqual(all)
    expect((await signIns({ wrong: ['1', '2'] })).every(([, what]) => what === 'Wrong')).toBe(true)
    await q('DELETE FROM signin_log')
    expect(await render(ADMIN)).toContain('No sign-ins yet.')
  })
})

describe('the changes to staff logins', () => {
  it('says whose, by whom and what in plain words, newest first, and only the newest 100', async () => {
    const [whose, by] = [await newStaff(payload, 'editor'), await newStaff(payload, 'admin')]
    await q('DELETE FROM totp_reset_log')
    expect(await render(ADMIN)).toContain('No changes yet.')
    const add = (user: string, admin: string, action: string) => q('INSERT INTO totp_reset_log (user_id, reset_by, action) VALUES ($1, $2, $3)', [user, admin, action])
    await add(whose.id, by.id, 'code')
    await add(whose.id, by.id, 'password')
    await add(crypto.randomUUID(), crypto.randomUUID(), 'email')
    const last = async () => tables(await render(ADMIN)).at(-1)!
    expect((await last()).map((r) => r.slice(1))).toEqual([
      ['deleted', 'deleted', 'Email address changed'],
      [whose.email, by.email, 'New password set'],
      [whose.email, by.email, '2-step login reset'],
    ])
    await q(`INSERT INTO totp_reset_log (user_id, reset_by) SELECT $1, $2 FROM generate_series(1, 150)`, [whose.id, by.id])
    expect(await last()).toHaveLength(100)
  })

  it('has words for a person that was made', async () => {
    // Stream L adds `created` to the CHECK of the table; here the word itself.
    expect((await import('../src/signInLogRead')).CHANGES.created).toBe('Login made')
  })
})

describe('who sees it', () => {
  const people: [string, object | null, boolean][] = [
    ['a visitor', null, false],
    ['a student', { collection: 'accounts', kind: 'student', _strategy: 'local-jwt' }, false],
    ['a student claiming a role', { collection: 'accounts', role: 'admin', _strategy: 'totp' }, false],
    ['a company', { collection: 'accounts', kind: 'company', _strategy: 'local-jwt' }, false],
    ...(['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'] as const).map((role): [string, object, boolean] => [role, staff('x', role), false]),
    ['admin without 2-step', staff('x', 'admin', false), false],
    ['a deactivated admin', { ...staff('x', 'admin'), deactivatedAt: '2026-01-01T00:00:00Z' }, false],
    ['admin with 2-step', ADMIN, true],
  ]
  it('a visitor: is sent to the sign-in page with the page asked for, and nothing is read', async () => {
    await q('INSERT INTO signin_log (success) VALUES (false)')
    const spy = vi.spyOn(payload.db.pool, 'query')
    const answer = await render(null, { wrong: '1' }).catch((e) => e)
    const reads = spy.mock.calls.length
    spy.mockRestore()
    expect(answer).toMatchObject({ digest: 'NEXT_REDIRECT;replace;/admin/login?redirect=%2Fadmin%2Fsign-in-log%3Fwrong%3D1;307;' })
    expect(reads).toBe(0)
  })
  for (const [name, user, sees] of people.filter(([, user]) => user)) {
    it(`${name}: ${sees ? 'sees the log' : 'is told no, and nothing is read'}`, async () => {
      await q('INSERT INTO signin_log (success) VALUES (false)')
      const spy = vi.spyOn(payload.db.pool, 'query')
      const html = await render(user, { wrong: '1' })
      const reads = spy.mock.calls.length
      spy.mockRestore()
      expect(html.includes('unknown email address')).toBe(sees)
      expect(html.includes('You do not have access to this page.')).toBe(!sees)
      expect(html.includes('<table') || html.includes('<form')).toBe(sees)
      expect(reads > 0).toBe(sees)
    })
  }
  it('only Admins get the link in the side menu', () => {
    for (const [name, user] of people) {
      const { role, collection, deactivatedAt } = (user ?? {}) as { role?: string; collection?: string; deactivatedAt?: string }
      expect(renderToStaticMarkup(SignInLogLink({ user } as never)).includes('/admin/sign-in-log'), name).toBe(role === 'admin' && collection === 'users' && !deactivatedAt)
    }
  })
  it('no API answers with a row: the two tables are not collections', async () => {
    const admin = new Browser()
    await admin.enrol((await newStaff(payload, 'admin')).email)
    for (const path of ['signin_log', 'signin-log', 'sign-in-log', 'totp_reset_log', 'totp-reset-log']) expect([path, (await admin.send('GET', `/${path}`)).status]).toEqual([path, 404])
    const slugs = payload.config.collections.map((c) => c.slug.replaceAll('-', '_'))
    expect(slugs).not.toContain('signin_log')
    expect(slugs).not.toContain('totp_reset_log')
  })
})
