import type { Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { newStaff, payloadInstance } from './helpers'
import { students } from './portal.helpers'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

// The database refuses rows that make no sense (doc 07): `applicationChecks`, `slotIndexes`, `companyIndexes`. Beside each, a right row that it takes.
let payload: Payload
beforeAll(async () => { payload = await payloadInstance() })
afterAll(() => payload.destroy())

const stored = async (table: string, row: Record<string, unknown>) => {
  const c = await payload.db.pool.connect()
  try {
    await c.query('BEGIN')
    await c.query(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map((_, i) => `$${i + 1}`)})`, Object.values(row))
    return 'stored'
  } catch (err) {
    return (err as { constraint?: string }).constraint
  } finally {
    await c.query('ROLLBACK')
    c.release()
  }
}

describe('an application', () => {
  const at = new Date()
  const base = { student_name: 'T', student_email: 't@test.invalid', partner_name: 'P', campus_name: 'C', course_title: 'K', intake_year: 2027, intake_month: 9 }
  const closed = { closed_at: at, outcome: 'withdrawn' }
  it.each<[string, Record<string, unknown>, string]>([
    ['started', { status: 'started' }, 'stored'],
    ['sent', { status: 'offer', submitted_at: at }, 'stored'],
    ['closed', { status: 'withdrawn', submitted_at: at, ...closed }, 'stored'],
    ['closed, its papers deleted', { status: 'withdrawn', submitted_at: at, ...closed, papers_deleted_at: at }, 'stored'],
    ['sent and "started"', { status: 'started', submitted_at: at }, 'applications_sent_check'],
    ['further, but never sent', { status: 'offer' }, 'applications_sent_check'],
    ['closed, but never sent', { status: 'started', ...closed }, 'applications_closed_sent_check'],
    ['its papers deleted while it is open', { status: 'offer', submitted_at: at, papers_deleted_at: at }, 'applications_papers_closed_check'],
  ])('%s', async (_, row, answer) => expect(await stored('applications', { ...base, ...row })).toBe(answer))
})

it('a consultation that staff booked names the student', async () => {
  const [{ id: staff }, [student]] = [await newStaff(payload, 'adviser'), await students(payload, 1)]
  const row = { starts_at: new Date(), meet_link: 'x', booked_by_staff_id: staff }
  expect(await stored('consultation_slots', { ...row, booked_by_id: student.id })).toBe('stored')
  expect(await stored('consultation_slots', row)).toBe('consultation_slots_booked_for_check')
})

it('a place in a company is of one person or of one invite', async () => {
  const [student] = await students(payload, 1)
  const [person, invite] = [{ account_id: student.id }, { invite_email: 'i@test.invalid' }]
  for (const row of [person, invite]) expect(await stored('company_members', { member_role: 'member', ...row })).toBe('stored')
  for (const row of [{}, { ...person, ...invite }]) expect(await stored('company_members', { member_role: 'member', ...row })).toBe('company_members_one_check')
})
