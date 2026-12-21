import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { exportPerson } from '../src/accounts/exportPerson'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, signIn } from './accounts.helpers'
import { publish } from './facts.helpers'
import { payloadInstance } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
})
afterAll(() => payload.destroy())
const q = async (text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
const ask = { format: 'json', currentPassword: PASSWORD }

describe('download my data', () => {
  it('gives the student everything held about them, and nothing about anyone else', async () => {
    const [s, other] = [await signedIn(payload, { name: 'মোহাম্মদ', phone: '+353 1 000 0000' }), await signedIn(payload)]
    await signIn(s.email, 'wrong-password-123')
    const [course, gone] = [await publish(payload, 'courses'), await publish(payload, 'courses')]
    const scholarship = await publish(payload, 'scholarships')
    for (const body of [{ course: course.id }, { course: gone.id }, { scholarship: scholarship.id }]) await s.post('/saved-items/save', body)
    await other.post('/saved-items/save', { course: course.id })
    await q('UPDATE courses SET archived_at = now() WHERE id = $1', [gone.id])

    const res = await s.post('/accounts/export', ask)
    expect(res.status).toBe(200)
    expect(Object.fromEntries(['content-type', 'cache-control', 'x-content-type-options'].map((h) => [h, res.headers.get(h)]))).toEqual({
      'content-type': 'application/json',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
    })
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="iec-my-data-\d{4}-\d\d-\d\d\.json"$/)
    expect(res.json.account).toMatchObject({ id: s.id, email: s.email, name: 'মোহাম্মদ', phone: '+353 1 000 0000', dateOfBirth: '2000-01-31', emailConfirmed: true })
    expect(res.json.savedItems.map((i: { id: string; title: string | null }) => [i.id, i.title])).toEqual([
      [scholarship.id, (scholarship as { title?: string }).title],
      [gone.id, null],
      [course.id, (course as { title?: string }).title],
    ])
    expect(res.json.sessions).toHaveLength(1)
    expect(res.json.signIns).toMatchObject({ total: 2, newest: [{ success: false }, { success: true }] })
    expect(res.text).not.toContain(other.id)
    expect(res.text).not.toContain(other.email)
  })

  it('puts each stored value under its own name', async () => {
    const s = await signedIn(payload)
    const day = (n: number) => `2026-03-${String(n).padStart(2, '0')}T10:00:00.000Z`
    const [{ level }] = await q(`SELECT (enum_range(NULL::enum_accounts_level_wanted))[1]::text AS level`)
    await q(
      `UPDATE accounts SET name = 'A name', phone = 'a phone', country = 'a country', level_wanted = $2, intake_wanted = 'an intake', pending_email = 'pending@example.test',
        marketing_consent = true, marketing_consent_at = $3, created_at = $4, updated_at = $5, last_signin_at = $6, dormant_warned_at = $7,
        pending_email_expires_at = $8, reset_password_requested_at = $9, dormant_delete_after = $10 WHERE id = $1`,
      [s.id, level, ...[1, 2, 3, 4, 5, 6, 7, 8].map(day)],
    )
    const [{ hash }] = await q('SELECT hash FROM accounts WHERE id = $1', [s.id])
    const req = await createLocalReq({ user: { id: s.id, collection: 'accounts' } as never }, payload)
    expect((await exportPerson(req, { id: s.id } as never, hash))!.account).toEqual({
      id: s.id,
      kind: 'student',
      name: 'A name',
      email: s.email,
      emailConfirmed: true,
      dateOfBirth: '2000-01-31',
      phone: 'a phone',
      country: 'a country',
      levelWanted: level,
      intakeWanted: 'an intake',
      marketingConsent: true,
      marketingConsentAt: day(1),
      createdAt: day(2),
      updatedAt: day(3),
      lastSigninAt: day(4),
      dormantWarnedAt: day(5),
      dormantDeleteAfter: day(8),
      pendingEmail: 'pending@example.test',
      pendingEmailExpiresAt: day(6),
      passwordResetRequestedAt: day(7),
    })
  })

  it('gives a PDF as bytes', async () => {
    const s = await signedIn(payload)
    const res = await s.post('/accounts/export', { ...ask, format: 'pdf' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(res.headers.get('content-disposition')).toContain('.pdf"')
    expect(res.bytes.subarray(0, 5).toString()).toBe('%PDF-')
    expect(res.bytes.subarray(-6).toString()).toContain('%%EOF')
  })
})
