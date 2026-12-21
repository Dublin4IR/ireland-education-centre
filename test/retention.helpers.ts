import type { Payload } from 'payload'
import { vi } from 'vitest'
import { fakeMail, newEmail } from './accounts.helpers'
import { CLEAN, objects } from './fakeS3'

// Rows for the deletion jobs (M11), written in SQL so a test can stand on the exact day. `NOW` is about the real clock:
// what other test files left in the database is from today, so it is never due.
export const NOW = new Date()
export const q = async (payload: Payload, text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows

// The moment a period ends, by the database's own calendar, moved by `days`: 1 is a day before the limit, -1 a day after it.
export const ago = async (payload: Payload, period: string, days = 0) =>
  ((await q(payload, `SELECT $1::timestamptz - $2::interval + make_interval(days => $3) AS at`, [NOW.toISOString(), period, days]))[0].at as Date).toISOString()

// An adapter that works, as opposed to Payload's console one, which only pretends to send.
export const workingMail = (payload: Payload) => {
  ;(payload.email as { name: string }).name = 'fake'
  return fakeMail(payload)
}
export const noAdapter = (payload: Payload) => void ((payload.email as { name: string }).name = 'console')

export const newPerson = async (payload: Payload, more: { kind?: string; verified?: boolean; lastSignin?: string | null; created?: string; warned?: string | null; deleteAfter?: string | null } = {}) => {
  const email = newEmail()
  const [{ id }] = await q(
    payload,
    `INSERT INTO accounts (kind, name, email, _verified, last_signin_at, created_at, dormant_warned_at, dormant_delete_after) VALUES ($1, 'Retention Test', $2, $3, $4, coalesce($5::timestamptz, now()), $6, $7) RETURNING id`,
    [more.kind ?? 'student', email, more.verified ?? true, more.lastSignin ?? null, more.created ?? null, more.warned ?? null, more.deleteAfter ?? null],
  )
  return { id: id as string, email }
}
export const personThere = async (payload: Payload, id: string) => (await q(payload, 'SELECT 1 FROM accounts WHERE id = $1', [id])).length === 1

// A sent application, closed at `closed` (null: open), with an answer, a note in its history, one paper, one enrolment proof
// and their files in the fake S3.
export const newCase = async (payload: Payload, { closed = null, student, papersDeleted = null, sent = true }: { closed?: string | null; student?: string | null; papersDeleted?: string | null; sent?: boolean } = {}) => {
  const owner = student === undefined ? (await newPerson(payload)).id : student
  const [{ id }] = await q(
    payload,
    `INSERT INTO applications (student_id, student_name, student_email, partner_name, course_title, campus_name, intake_month, intake_year, status, submitted_at, closed_at, outcome, answers, papers_deleted_at)
     VALUES ($1, 'Retention Test', $2, 'P', 'C', 'K', 9, 2020, $3, $4, $5, $6, '{"note":"private"}', $7) RETURNING id`,
    [owner, newEmail(), closed ? 'enrolled' : sent ? 'offer' : 'started', sent ? (closed ?? NOW.toISOString()) : null, closed, closed ? 'enrolled' : null, papersDeleted],
  )
  await q(payload, `INSERT INTO application_events (application_id, from_status, to_status, note) VALUES ($1, 'started', 'started', NULL), ($1, 'offer', 'enrolled', 'a private note')`, [id])
  const file = async (type: string) => {
    const name = `${crypto.randomUUID()}.pdf`
    const [{ id: doc }] = await q(payload, `INSERT INTO student_documents (application_id, student_id, doc_type, scan_status, filename, prefix, mime_type, filesize) VALUES ($1, $2, $3, 'clean', $4, 'docs', 'application/pdf', 5) RETURNING id`, [id, owner, type, name])
    await q(payload, `INSERT INTO document_access_log (document_id, student_id, action) VALUES ($1, $2, 'upload'), ($1, $2, 'view')`, [doc, owner])
    objects.set(`docs/${name}`, { body: Buffer.from('%PDF-'), type: 'application/pdf', tags: CLEAN, modified: new Date() })
    return { id: doc as string, key: `docs/${name}` }
  }
  return { id: id as string, student: owner, paper: await file('cv'), proof: await file('enrolment_proof') }
}
export type Case = Awaited<ReturnType<typeof newCase>>

// Everything there is of one case.
export const stateOf = async (payload: Payload, c: Case) => {
  const [app] = await q(payload, 'SELECT closed_at, answers, papers_deleted_at FROM applications WHERE id = $1', [c.id])
  const docs = (await q(payload, 'SELECT id FROM student_documents WHERE id = ANY($1)', [[c.paper.id, c.proof.id]])).map((r) => r.id)
  const log = async (id: string) => (await q(payload, 'SELECT action FROM document_access_log WHERE document_id = $1 ORDER BY id', [id])).map((r) => r.action as string)
  return {
    exists: Boolean(app),
    answers: Boolean(app?.answers),
    papersDeleted: Boolean(app?.papers_deleted_at),
    events: (await q(payload, 'SELECT note FROM application_events WHERE application_id = $1 ORDER BY id', [c.id])).length,
    notes: (await q(payload, 'SELECT 1 FROM application_events WHERE application_id = $1 AND note IS NOT NULL', [c.id])).length,
    paper: { row: docs.includes(c.paper.id), file: objects.has(c.paper.key), log: await log(c.paper.id) },
    proof: { row: docs.includes(c.proof.id), file: objects.has(c.proof.key), log: await log(c.proof.id) },
  }
}
const FULL = { row: true, file: true, log: ['upload', 'view'] }
const GONE = { row: false, file: false, log: ['delete'] }
export const WHOLE = { exists: true, answers: true, papersDeleted: false, events: 2, notes: 1, paper: FULL, proof: FULL }
export const AFTER_TIER_1 = { exists: true, answers: false, papersDeleted: true, events: 2, notes: 0, paper: GONE, proof: FULL }
export const AFTER_TIER_2 = { exists: false, answers: false, papersDeleted: false, events: 0, notes: 0, paper: GONE, proof: GONE }

// Takes away what these helpers made and what is old enough to be due, so no test meets another one's rows.
export const clean = async (payload: Payload) => {
  await q(payload, `
    DELETE FROM document_access_log WHERE document_id IN (SELECT id FROM student_documents WHERE filename IS NOT NULL AND application_id IN (SELECT id FROM applications WHERE student_name = 'Retention Test'));
    DELETE FROM student_documents WHERE application_id IN (SELECT id FROM applications WHERE student_name = 'Retention Test');
    DELETE FROM application_events WHERE application_id IN (SELECT id FROM applications WHERE student_name = 'Retention Test');
    DELETE FROM applications WHERE student_name = 'Retention Test';
    DELETE FROM accounts WHERE name = 'Retention Test' OR last_signin_at < now() - interval '1 year' OR (last_signin_at IS NULL AND created_at < now() - interval '1 year');
    DELETE FROM company_members WHERE company_id IN (SELECT id FROM companies WHERE name LIKE 'Retention %');
    DELETE FROM quote_requests WHERE company_name LIKE 'Retention %' OR created_at < now() - interval '2 months';
    DELETE FROM signups WHERE coalesce(confirmed_at, created_at) < now() - interval '2 months';
    DELETE FROM companies WHERE name LIKE 'Retention %' OR empty_since < now() - interval '2 months';
    DELETE FROM stopped_runs`)
}

// A temporary trigger that makes the database refuse any write to one row, as a real fault would. `commit`: the writes go
// through and the commit is refused.
export const refuseWrites = async <T>(payload: Payload, table: string, id: string, run: () => Promise<T>, at: 'write' | 'commit' = 'write'): Promise<T> => {
  const name = `test_refuse_${id.replaceAll('-', '')}`
  const [kind, when, late] = at === 'write' ? ['', 'BEFORE', ''] : ['CONSTRAINT', 'AFTER', 'DEFERRABLE INITIALLY DEFERRED']
  await q(payload, `CREATE FUNCTION ${name}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$;
    CREATE ${kind} TRIGGER ${name} ${when} UPDATE OR DELETE ON ${table} ${late} FOR EACH ROW WHEN (OLD.id = '${id}') EXECUTE FUNCTION ${name}()`)
  try {
    return await run()
  } finally {
    await q(payload, `DROP TRIGGER ${name} ON ${table}; DROP FUNCTION ${name}()`)
  }
}

// How many rows make a run stop: more than 50 and more than a tenth of the table they are added to.
export const overCap = async (payload: Payload, table: string) => Math.max(51, Math.ceil((await q(payload, `SELECT count(*)::int AS n FROM ${table}`))[0].n / 9) + 1)

export const quiet = (payload: Payload) => {
  payload.logger.level = 'silent'
  return vi.spyOn(payload.logger, 'error')
}
