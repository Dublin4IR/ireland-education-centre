import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { signedIn } from './accountItems.helpers'
import { api, newAccount } from './accounts.helpers'
import { makeRow, op, publish, uid } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent' // payload-totp logs an error per request: Next's cookies() needs a running server
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows

describe('saved items', () => {
  it('saves a course and a scholarship once each, lists them with their details, and removes them', async () => {
    const s = await signedIn(payload)
    const course = (await publish(payload, 'courses', { title: 'MSc Saved' })).id
    const scholarship = (await publish(payload, 'scholarships')).id
    for (const body of [{ course }, { course }, { scholarship }]) expect((await s.post('/saved-items/save', body)).status).toBe(200)
    await Promise.all(Array.from({ length: 5 }, () => s.post('/saved-items/save', { course })))
    const docs = await s.saved()
    expect(docs).toHaveLength(2)
    expect(docs.find((d) => d.course)).toMatchObject({ account: s.id, course: { id: course, title: 'MSc Saved' } })
    for (const body of [{ course }, { course }]) expect((await s.post('/saved-items/unsave', body)).status).toBe(200)
    expect(await s.saved()).toMatchObject([{ scholarship: { id: scholarship } }])
  })

  it('a course that left the site comes back as its id only, and can still be removed', async () => {
    const s = await signedIn(payload)
    const course = await publish(payload, 'courses')
    await s.post('/saved-items/save', { course: course.id })
    await op(payload, 'update', 'courses', { archivedAt: new Date().toISOString(), _status: 'published' }, { id: course.id })
    for (const query of ['', '?draft=true', '?depth=2']) {
      const { json } = await api('GET', `/saved-items${query}`, undefined, { cookie: s.cookie })
      expect(json.docs[0].course, query).toBe(course.id)
    }
    await s.post('/saved-items/unsave', { course: course.id })
    expect(await s.saved()).toEqual([])
  })

  it('a deleted scholarship leaves no empty row', async () => {
    const s = await signedIn(payload)
    // Only one that was never on the site can be deleted, and the button saves only what is there: a row by hand.
    const { id } = await op(payload, 'create', 'scholarships', await makeRow(payload, 'scholarships'), { draft: true })
    await q('INSERT INTO saved_items (account_id, scholarship_id) VALUES ($1, $2)', [s.id, id])
    await op(payload, 'delete', 'scholarships', {}, { id })
    expect(await q('SELECT id FROM saved_items WHERE account_id = $1', [s.id])).toEqual([])
  })

  it('the database itself refuses a row with both links, or the same course twice', async () => {
    const { id } = await newAccount(payload)
    const [course, scholarship] = [(await publish(payload, 'courses')).id, (await publish(payload, 'scholarships')).id]
    const insert = (c: unknown, s: unknown) => q('INSERT INTO saved_items (account_id, course_id, scholarship_id) VALUES ($1, $2, $3)', [id, c, s])
    await expect(insert(course, scholarship)).rejects.toThrow('saved_items_one_target_check')
    await insert(course, null)
    await expect(insert(course, null)).rejects.toThrow('saved_items_account_course_idx')
  })
})

describe('saved items: who may do what', () => {
  it('visitors, staff and company people cannot save', async () => {
    const course = (await publish(payload, 'courses')).id
    const company = await signedIn(payload, { kind: 'company' })
    const { email } = await newStaff(payload, 'admin')
    const staffCookie = (await api('POST', '/users/login', { email, password: 'not-a-real-password-1' })).headers.get('set-cookie')!.split(';')[0]
    for (const path of ['/saved-items/save', '/saved-items/unsave']) {
      expect((await api('POST', path, { course })).status).toBe(401)
      expect((await api('POST', path, { course }, { cookie: staffCookie })).status).toBe(401)
      expect((await company.post(path, { course })).status).toBe(403)
    }
    expect((await api('GET', '/saved-items')).status).toBe(403)
  })

  it('nobody reaches another student\'s rows, and naming an account in the request changes nothing', async () => {
    const [a, b] = [await signedIn(payload), await signedIn(payload)]
    const course = (await publish(payload, 'courses')).id
    await a.post('/saved-items/save', { course, account: b.id, account_id: b.id, createdAt: '2001-01-01T00:00:00.000Z' })
    expect(await b.saved()).toEqual([])
    const [{ id, createdAt }] = (await a.saved()) as { id: string; createdAt: string }[]
    expect(new Date(createdAt).getFullYear()).toBeGreaterThan(2025)
    expect((await b.post('/saved-items/unsave', { course, account: a.id })).status).toBe(200)
    expect(await a.saved()).toHaveLength(1)
    expect((await api('GET', `/saved-items/${id}`, undefined, { cookie: b.cookie })).status).toBe(404)
    // Payload's own writes are closed, also for the owner.
    expect((await api('POST', '/saved-items', { course }, { cookie: a.cookie })).status).toBe(403)
    expect((await api('PATCH', `/saved-items/${id}`, { account: b.id }, { cookie: a.cookie })).status).toBe(403)
    expect((await api('DELETE', `/saved-items/${id}`, undefined, { cookie: a.cookie })).status).toBe(403)
  })

  it('a hidden course answers exactly like one that does not exist', async () => {
    const s = await signedIn(payload)
    const draft = (await publish(payload, 'courses', { _status: 'draft' })).id
    const answers = await Promise.all([draft, uid()].map((course) => s.post('/saved-items/save', { course })))
    expect(answers.map((a) => [a.status, a.text])).toEqual([[404, answers[1].text], [404, answers[1].text]])
    expect(await s.saved()).toEqual([])
  })

  it('odd bodies get a plain refusal, never a server error or an empty row', async () => {
    const s = await signedIn(payload)
    const id = uid()
    const bodies = [{}, { course: null }, { course: "' OR 1=1 --" }, { course: [id] }, { course: { equals: id } }, { course: id, scholarship: id }, { account: id }]
    for (const body of bodies) {
      for (const path of ['/saved-items/save', '/saved-items/unsave']) expect((await s.post(path, body)).status, JSON.stringify(body)).toBe(400)
    }
    expect(await s.saved()).toEqual([])
  })
})
