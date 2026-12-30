import type { Payload } from 'payload'
import { signedIn } from './accountItems.helpers'
import { staffBrowser } from './applications.helpers'
import type { newStaff } from './helpers'

export const MEET = 'https://meet.google.com/abc-defg-hij'
// A room of its own for each call: ten letters.
export const newMeet = () => {
  const code = Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => String.fromCharCode(97 + (n % 26))).join('')
  return `https://meet.google.com/${code.slice(0, 3)}-${code.slice(3, 7)}-${code.slice(7)}`
}

// A staff member signed in with 2-step passed. The test file needs the next/headers mock of test/http.ts.
export const staffMember = async (payload: Payload, role: Parameters<typeof newStaff>[1]) => {
  const browser = await staffBrowser(payload, role)
  return { id: browser.id, email: browser.email, browser, post: (path: string, body: unknown) => browser.send('POST', path, body) }
}

// A slot written straight into the table. `at` is SQL, so it counts on the database's clock.
export const newSlot = async (payload: Payload, adviser: string, at = `now() + interval '1 day'`, student: string | null = null, link = MEET) =>
  (
    await payload.db.pool.query(
      `INSERT INTO consultation_slots (adviser_id, starts_at, meet_link, booked_by_id, booked_at) VALUES ($1, ${at}, $2, $3::uuid, CASE WHEN $3::uuid IS NOT NULL THEN now() END) RETURNING id`,
      [adviser, link, student],
    )
  ).rows[0].id as string

export const students = (payload: Payload, count: number) => Promise.all(Array.from({ length: count }, () => signedIn(payload)))
