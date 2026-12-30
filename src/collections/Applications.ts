import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { check, uniqueIndex } from '@payloadcms/db-postgres/drizzle/pg-core'
import {
  APIError,
  Forbidden,
  UnauthorizedError,
  ValidationError,
  type Access,
  type CollectionAfterChangeHook,
  type CollectionBeforeChangeHook,
  type CollectionConfig,
  type Endpoint,
  type Field,
  type FieldAccess,
  type FieldHook,
  type Payload,
  type PayloadRequest,
} from 'payload'
import { accountId, advisers, denyAll, hasRole, verifiedStaffField } from '../access'
import { emails } from '../accounts/emails'
import { post, signedInStudent } from '../accounts/endpoints'
import { correctionError, dublinToday, isRealDay } from '../accounts/rules'
import { missing, readAnswers, sameAnswers, text, type Answers } from '../applications/answers'
import { addLabel, applicationLabel, askLabel } from '../applications/label'
import { requireTx } from '../db/tables'
import { dropDocuments } from '../documents/files'
import { removeFiles } from '../documents/storage'
import { later } from '../later'
import type { Application, Campus, Course, Offering, Partner } from '../payload-types'
import { UUID } from './SavedItems'

const MAX_OPEN = 3 // D-147: a constant, not a setting
const MAX_NOTE = 500

type Tx = Pick<Awaited<ReturnType<typeof requireTx>>, 'execute'>

const refuse = (errors: Partial<Record<string, string>>) =>
  new ValidationError({ collection: 'applications', errors: Object.entries(errors).map(([path, message]) => ({ path, message: message! })) })

// Every step is kept with who and when (C14). Nobody set: the system, or a student whose account is gone.
// The clock, not now(): now() is when the transaction began, so of two that waited for each other the later could look earlier.
const addEvent = (tx: Tx, e: { id: string; from: string; to: string; user?: unknown; account?: unknown; note?: string | null }) =>
  tx.execute(sql`
    INSERT INTO application_events (application_id, from_status, to_status, by_user_id, by_account_id, note, created_at)
    VALUES (${e.id}, ${e.from}, ${e.to}, ${e.user ?? null}, ${e.account ?? null}, ${e.note ?? null}, clock_timestamp())`)

// Runs after the answer. Reads the row again then, so a change that was undone or an account deleted meanwhile sends nothing.
const tellStudent = (payload: Payload, id: string, status: string) =>
  later(payload, async () => {
    const { rows } = await payload.db.drizzle.execute<{ student_email: string }>(
      sql`SELECT student_email FROM applications WHERE id = ${id} AND status = ${status} AND student_id IS NOT NULL`,
    )
    if (rows[0]) await payload.sendEmail({ to: rows[0].student_email, ...emails.somethingChanged() })
  })

// Locks the student's row, so two requests cannot both see a free place, and a delete of the account waits or wins
// (doc 07 8.1). Throws outside a transaction, where the lock would be let go at once.
export const lockStudent = async (req: PayloadRequest, id: unknown) => {
  const tx = await requireTx(req)
  const { rows } = await tx.execute<{ name: string; email: string }>(sql`SELECT name, email FROM accounts WHERE id = ${id ?? null} AND kind = 'student' FOR UPDATE`)
  if (!rows[0]) throw new APIError('An application needs a student account.', 409)
  return { tx, ...rows[0] }
}

// Whether the student may have one more open application, for this intake. Only right while the account is locked.
const noPlace = async (tx: Tx, student: unknown, offering: unknown) => {
  const { rows } = await tx.execute<{ offering_id: string }>(sql`SELECT offering_id FROM applications WHERE student_id = ${student} AND closed_at IS NULL`)
  return rows.some((r) => r.offering_id === offering) ? 'same' : rows.length >= MAX_OPEN ? 'full' : null
}

// On the operation, not in the endpoint, so nothing can make an application without the limit.
const begin = async (data: Partial<Application>, req: PayloadRequest) => {
  const { tx, name, email } = await lockStudent(req, data.student)
  const no = await noPlace(tx, data.student, data.offering)
  if (no === 'same') throw new APIError('You already have an open application for this course and intake.', 409)
  if (no === 'full') {
    throw new APIError(`You have ${MAX_OPEN} open applications, which is the most. Finish one, delete one you have not sent, or ask your adviser to withdraw one.`, 409)
  }
  return { ...data, studentName: name, studentEmail: email, status: 'started' }
}

// Repairs a staff mistake (D-205), so a passed deadline does not matter. Null when it may be opened.
const cannotReopen = async (tx: Tx, req: PayloadRequest, { student, offering, papersDeletedAt }: Application, loaded: string | null) => {
  if (!hasRole(req.user, 'admin')) return 'This application is closed. Only an Admin can open it again.'
  if (loaded === null) return 'To open a closed application again, send the status it has now as `loadedStatus`.'
  if (papersDeletedAt) return 'The papers and answers of this application were deleted, so it cannot be opened again. The student can start a new one.'
  const no = await noPlace(tx, student, offering)
  if (no === 'same') return 'The student already has another open application for the same course and intake.'
  return no && `The student has ${MAX_OPEN} open applications, which is the most. One of them has to be closed or deleted first.`
}

// Staff change the status and nothing else. Payload writes a whole row back from an old read, so the row is read again
// under a lock, and only the status and what follows from it is changed.
const guard: CollectionBeforeChangeHook<Application> = async ({ data, operation, originalDoc, req }) => {
  if (operation === 'create') return begin(data, req)
  const tx = await requireTx(req)
  const { id, student } = originalDoc!
  // The account first, as in deletePerson and `begin`: a reopening counts the open ones. Null once the account is deleted.
  await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${student ?? null} FOR UPDATE`)
  await tx.execute(sql`SELECT 1 FROM applications WHERE id = ${id} FOR UPDATE`)
  const now = await req.payload.db.findOne<Application>({ collection: 'applications', joins: false as never, req, where: { id: { equals: id } } })
  if (!now) throw new APIError('Not found.', 404)
  // The form sends its status with every save, so an old screen would undo, or reopen, what a colleague has just changed.
  const loaded = data.loadedStatus ?? null
  if (loaded !== null && loaded !== now.status) {
    throw refuse({ status: 'The status of this application changed meanwhile, so nothing was saved. Copy your note if you need it. Reload the page and try again.' })
  }

  const note = typeof data.statusNote === 'string' ? data.statusNote.trim() || null : (data.statusNote ?? null)
  // Checked here: the note leaves the row before Payload checks the fields.
  const wrong = note === null ? null : text(MAX_NOTE)(note)
  if (wrong) throw refuse({ statusNote: wrong })
  // A status this request did not change is not written, even if someone else changed it meanwhile.
  const key = data.status === originalDoc!.status ? now.status : data.status
  if (key === now.status) {
    if (note) throw refuse({ statusNote: 'A note is kept with a change of status. Change the status too.' })
    return now
  }
  // Waits for an Admin who is just saving the list, and makes the next one wait (src/globals/SiteSettings.ts).
  await tx.execute(sql`SELECT 1 FROM site_settings FOR SHARE`)
  const { applicationStatuses } = await req.payload.findGlobal({ slug: 'site-settings', depth: 0, req })
  const to = applicationStatuses?.find((s) => s.key === key)
  const problem = !now.submittedAt
    ? 'The student has not sent this application yet.'
    : !now.student
      ? 'The student deleted their account, so this record is closed.'
      : !to
        ? 'This status is not in the list in the site settings.'
        : to.key === 'started'
          ? 'A sent application cannot go back to Started.'
          : now.closedAt && !to.isClosing
            ? await cannotReopen(tx, req, now, loaded)
            : null
  if (problem || !to) throw refuse({ status: problem! })

  await addEvent(tx, { id, from: now.status, to: to.key, user: req.user?.collection === 'users' ? req.user.id : null, note })
  tellStudent(req.payload, id, to.key)
  return {
    ...now,
    status: to.key,
    closedAt: to.isClosing ? (now.closedAt ?? new Date().toISOString()) : null, // the first date starts the retention clock, a reopening stops it
    outcome: to.isClosing ? (to.defaultOutcome ?? 'other') : null,
  }
}

const firstEvent: CollectionAfterChangeHook<Application> = async ({ doc, operation, req }) => {
  if (operation !== 'create') return
  const account = typeof doc.student === 'object' ? doc.student?.id : doc.student
  await addEvent(await requireTx(req), { id: doc.id, from: doc.status, to: doc.status, account })
}

// Not past its month or its deadline, by the Irish calendar.
export const takesApplications = (o: Pick<Offering, 'intakeYear' | 'intakeMonth' | 'applicationDeadline'>): boolean => {
  const today = dublinToday(new Date())
  if (`${o.intakeYear}-${String(o.intakeMonth).padStart(2, '0')}` < today.slice(0, 7)) return false
  return !o.applicationDeadline || dublinToday(new Date(o.applicationDeadline)) >= today
}

// What the public can see and can still be applied for, with the names an application keeps. Null when it is neither.
const openOffering = async (payload: Payload, id: string) => {
  const { docs } = await payload.find({ collection: 'offerings', where: { id: { equals: id } }, overrideAccess: false, depth: 2, limit: 1 })
  const [o] = docs
  const [course, campus] = [o?.course as Course, o?.campus as Campus]
  const partner = course?.partner as Partner
  if (!course?.title || !campus?.name || !partner?.name) return null // a part that is hidden comes back as its bare id
  if (!takesApplications(o)) return null
  return { offering: o.id, partnerName: partner.name, courseTitle: course.title, campusName: campus.name, intakeMonth: o.intakeMonth, intakeYear: o.intakeYear }
}

const start = post('/start', async (req, body) => {
  const student = signedInStudent(req)
  if (typeof body.offering !== 'string' || !UUID.test(body.offering)) throw new APIError('Send the id of one course intake.', 400)
  const copied = await openOffering(req.payload, body.offering)
  if (!copied) throw new APIError('This course intake does not exist or takes no applications now.', 404)
  const { id } = await req.payload.create({ collection: 'applications', data: { ...copied, student: student.id } as Application, depth: 0, overrideAccess: true, req })
  return Response.json({ message: 'Your application is started.', id })
})

const alreadySent = () => new APIError('This application was already sent. Write to your adviser if something has to change.', 409)
type Draft = { id: string; student: string; answers: Answers | null; offering: string }

// For the three endpoints below: the student's own unsent application. Someone else's answers like one that does not exist.
// The writes that follow ask for "own and unsent" again, because it may be sent in the meantime.
const onDraft = (path: string, handler: (req: PayloadRequest, draft: Draft, body: Record<string, unknown>) => Promise<Response>) =>
  post(path, async (req, body) => {
    const student = signedInStudent(req).id
    const id = String(req.routeParams?.id)
    if (!UUID.test(id)) throw new APIError('Not found.', 404)
    const { rows } = await req.payload.db.drizzle.execute<{ answers: Answers | null; offering: string; sent: boolean }>(
      sql`SELECT answers, offering_id AS offering, submitted_at IS NOT NULL AS sent FROM applications WHERE id = ${id} AND student_id = ${student}`,
    )
    if (!rows[0]) throw new APIError('Not found.', 404)
    if (rows[0].sent) throw alreadySent()
    return handler(req, { id, student, answers: rows[0].answers, offering: rows[0].offering }, body)
  })
const unsent = ({ id, student }: Draft) => sql`id = ${id} AND student_id = ${student} AND submitted_at IS NULL AND closed_at IS NULL`

const save = onDraft('/:id/answers', async ({ payload }, draft, body) => {
  await payload.db.drizzle.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${draft.student} FOR UPDATE`) // the account first, as everywhere
    // Read again under the lock: another tab may have saved other answers since.
    const { rows } = await tx.execute<{ answers: Answers | null }>(sql`SELECT answers FROM applications WHERE ${unsent(draft)} FOR UPDATE`)
    if (!rows[0]) throw alreadySent()
    const { answers, errors } = readAnswers(body.answers, rows[0].answers ?? {})
    if (Object.keys(errors).length) throw refuse(errors)
    await tx.execute(sql`UPDATE applications SET answers = ${JSON.stringify(answers)}::jsonb, updated_at = now() WHERE id = ${draft.id}`)
  })
  return Response.json({ message: 'Your answers are saved.' })
})

// `answers`, when given: what the page showed at the press. A student must not send what they did not see.
const changedElsewhere = () => new APIError('This application was changed in another tab or on another device. Look at the answers, then press Send again.', 409)
const send = onDraft('/:id/send', async ({ payload }, draft, body) => {
  if (body.answers !== undefined && !sameAnswers(body.answers, draft.answers ?? {})) throw changedElsewhere()
  const gaps = missing(draft.answers ?? {})
  if (Object.keys(gaps).length) throw refuse(gaps)
  if (!(await openOffering(payload, draft.offering))) throw new APIError('This course intake takes no applications any more. You can delete this application.', 409)
  const sent = await payload.db.drizzle.transaction(async (tx) => {
    // The account first, as in deletePerson: the event points at it, and the other order could lock both up.
    await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${draft.student} FOR UPDATE`)
    // Only with the answers that were checked above.
    const { rowCount } = await tx.execute(sql`
      UPDATE applications SET status = 'sent_to_iec', submitted_at = now(), updated_at = now()
      WHERE ${unsent(draft)} AND answers = ${JSON.stringify(draft.answers)}::jsonb`)
    if (rowCount) await addEvent(tx, { id: draft.id, from: 'started', to: 'sent_to_iec', account: draft.student })
    return Boolean(rowCount)
  })
  if (!sent) throw changedElsewhere()
  tellStudent(payload, draft.id, 'sent_to_iec')
  later(payload, async () => {
    const { docs } = await payload.find({ collection: 'users', where: { role: { equals: 'admin' }, deactivatedAt: { exists: false } }, pagination: false, depth: 0 })
    if (docs.length) await payload.sendEmail({ to: docs.map((d) => d.email), ...emails.applicationWaits() })
  })
  return Response.json({ message: 'Your application was sent to IEC.' })
})

// Its events and its papers go with it (G12; papers are only ever for an application, owner 18 Dec 2026). A sent one
// stays: only an adviser can withdraw it.
const remove = onDraft('/:id/delete', async ({ payload }, draft) => {
  const files = await payload.db.drizzle.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${draft.student} FOR UPDATE`) // the account first, as everywhere
    const { rowCount } = await tx.execute(sql`SELECT 1 FROM applications WHERE ${unsent(draft)} FOR UPDATE`)
    if (!rowCount) return null
    const files = await dropDocuments(tx, sql`application_id = ${draft.id}`, { account: draft.student })
    await tx.execute(sql`DELETE FROM application_events WHERE application_id = ${draft.id}`)
    await tx.execute(sql`DELETE FROM applications WHERE id = ${draft.id}`)
    return files
  })
  if (!files) throw alreadySent()
  await removeFiles(payload, files)
  return Response.json({ message: 'Your application was deleted.' })
})

// An Admin puts right what the student mistyped, after a look at the passport (B4). The date itself is in no message and no log.
const correctBirthDate = post('/:id/birth-date', async (req, { dateOfBirth, was }) => {
  if (!req.user) throw new UnauthorizedError(req.t)
  // Not `totpAccess`, as elsewhere: this file is read before the config, and the add-on needs that first.
  if (!hasRole(req.user, 'admin') || !verifiedStaffField({ req } as never)) throw new Forbidden(req.t)
  const id = String(req.routeParams?.id)
  if (!UUID.test(id)) throw new APIError('Not found.', 404)
  if (!isRealDay(was)) throw new APIError('Send the date it has now as `was`.', 400)
  const wrong = correctionError(dateOfBirth, was)
  if (wrong) throw new APIError(wrong, 400)
  await req.payload.db.drizzle.transaction(async (tx) => {
    const { rows: found } = await tx.execute<{ student: string | null }>(sql`SELECT student_id AS student FROM applications WHERE id = ${id}`)
    if (!found[0]) throw new APIError('Not found.', 404)
    // The account first, as everywhere, then the application as it is now.
    const { rows: accounts } = await tx.execute<{ day: string }>(sql`
      SELECT to_char(date_of_birth AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day FROM accounts WHERE id = ${found[0].student} FOR UPDATE`)
    const { rows: applications } = await tx.execute<{ status: string }>(sql`SELECT status FROM applications WHERE id = ${id} AND submitted_at IS NOT NULL FOR UPDATE`)
    if (!accounts[0] || !applications[0]) throw new APIError('The student has not sent this application yet, or deleted their account.', 409)
    if (accounts[0].day !== was) throw new APIError('The date of birth was changed meanwhile, so nothing was saved. Reload the page and look.', 409)
    await tx.execute(sql`UPDATE accounts SET date_of_birth = ${`${dateOfBirth}T00:00:00.000Z`}, updated_at = now() WHERE id = ${found[0].student}`)
    const { status } = applications[0]
    await addEvent(tx, { id, from: status, to: status, user: req.user!.id, note: 'Date of birth corrected' })
  })
  return Response.json({ message: 'The date of birth is corrected.' })
})

// The words for each status key, in order. Students may not read the rest of the staff list (closing, outcome).
export const statusLabels = async (payload: Payload) => {
  const { applicationStatuses } = await payload.findGlobal({ slug: 'site-settings', depth: 0 })
  return (applicationStatuses ?? []).map(({ key, label }) => ({ key, label }))
}
const statuses: Endpoint = {
  path: '/statuses',
  method: 'get',
  handler: async (req) => {
    signedInStudent(req)
    return Response.json({ statuses: await statusLabels(req.payload) })
  },
}

// Rules Payload config cannot express (doc 07 4.5). They land in the migration.
export const applicationChecks: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.applications,
    extraConfig: (t) => ({
      oneOpen: uniqueIndex('applications_one_open_idx').on(t.student, t.offering).where(sql`${t.closedAt} IS NULL`),
      outcome: check('applications_outcome_check', sql`(${t.closedAt} IS NULL) = (${t.outcome} IS NULL)`),
    }),
  })
  extendTable({
    table: schema.tables.application_events,
    extraConfig: (t) => ({ oneActor: check('application_events_one_actor_check', sql`num_nonnulls(${t.byUser}, ${t.byAccount}) <= 1`) }),
  })
  return schema
}

const isCaseStaff = (req: PayloadRequest) => hasRole(req.user, 'admin', 'adviser') // every Adviser sees every student (D-129)
const caseStaffField: FieldAccess = ({ req }) => isCaseStaff(req)
// Staff see all; a student only rows where `path` is their own account; company people nothing.
const staffOrOwn =
  (path: string): Access =>
  ({ req }) => {
    if (isCaseStaff(req)) return true
    const id = (req.user as { kind?: string } | null)?.kind === 'student' && accountId(req.user)
    return id ? { [path]: { equals: id } } : false
  }

// Set by the hooks and endpoints above, never from a request (doc 07 4.10).
const system = (field: object): Field => ({ ...field, access: { create: () => false, update: () => false } }) as Field
const copied = (name: string, more: object = {}) => system({ name, type: 'text', required: true, ...more })
const component = (name: string) => `/components/Applications#${name}`

// Doc 07 4.5. Students write through the endpoints only (G12). Once the account is deleted, the row is the short case
// record that stays.
export const Applications: CollectionConfig = {
  slug: 'applications',
  admin: {
    useAsTitle: 'label',
    defaultColumns: ['label', 'status', 'submittedAt'],
    listSearchableFields: ['studentName', 'studentEmail', 'courseTitle', 'partnerName'],
    components: { beforeListTable: [component('StatusFilter')] },
  },
  disableBulkEdit: true, // each change is a decision about one student and sends an email
  access: { create: denyAll, read: staffOrOwn('student'), update: advisers, delete: denyAll, readVersions: denyAll, unlock: denyAll },
  endpoints: [statuses, start, save, send, remove, correctBirthDate],
  hooks: { beforeOperation: [askLabel], beforeChange: [guard], afterChange: [firstEvent], afterRead: [addLabel] },
  fields: [
    applicationLabel,
    { name: 'studentLinks', type: 'ui', admin: { components: { Field: '/components/StudentLinks#StudentLinks' }, disableListColumn: true } },
    {
      name: 'status',
      type: 'text', // a key from the site settings, checked in `guard`
      required: true,
      access: { create: () => false },
      admin: { components: { Field: component('StatusField') } },
    },
    {
      // The status the sender saw, compared in `guard` and never stored. Server reads, such as the old row Payload fills a
      // gap in a request from, get null: so a request that leaves it out counts as leaving it out.
      name: 'loadedStatus',
      type: 'text',
      virtual: true,
      hooks: { afterRead: [({ data, overrideAccess }) => (overrideAccess ? null : (data?.status ?? null))] },
      access: { read: caseStaffField },
      admin: { hidden: true, disableListColumn: true, disableListFilter: true }, // hidden, but the form still sends it
    },
    {
      name: 'statusNote',
      type: 'text',
      virtual: true, // stored with the event
      hooks: { afterRead: [() => null] }, // empties the box after a save, or the next change would repeat the note
      maxLength: MAX_NOTE,
      access: { read: caseStaffField },
      admin: {
        readOnly: false, // Payload greys out virtual fields otherwise
        disableListColumn: true,
        disableListFilter: true,
        description: 'Optional, kept in the history with this change. The student does not see it in the portal, but it is in their data download.',
      },
    },
    // Not `required`: Payload blanks links on delete, which a NOT NULL column would refuse (G4). `begin` asks for it.
    system({ name: 'student', type: 'relationship', relationTo: 'accounts', maxDepth: 0, admin: { hidden: true } }),
    system({ name: 'offering', type: 'relationship', relationTo: 'offerings', maxDepth: 0, admin: { hidden: true } }),
    copied('studentName'),
    copied('studentEmail', { index: true }),
    // Only drawn: the date stays on the account, and no API gives it with the application (B3).
    system({ name: 'birthDate', type: 'ui', admin: { components: { Field: '/components/BirthDateField#BirthDateField' }, disableListColumn: true } }),
    copied('partnerName'),
    copied('courseTitle'),
    copied('campusName'),
    copied('intakeMonth', { type: 'number' }),
    copied('intakeYear', { type: 'number' }),
    system({ name: 'answers', type: 'json', admin: { components: { Field: component('AnswersField') }, disableListColumn: true, disableListFilter: true } }),
    system({ name: 'submittedAt', type: 'date' }),
    system({ name: 'closedAt', type: 'date', index: true }),
    system({ name: 'outcome', type: 'select', options: ['offer', 'refused', 'withdrawn', 'enrolled', 'other'] }),
    system({ name: 'papersDeletedAt', type: 'date', admin: { hidden: true } }),
    {
      name: 'history',
      type: 'join',
      collection: 'application-events',
      on: 'application',
      defaultSort: '-createdAt',
      defaultLimit: 50,
      admin: { allowCreate: false, defaultColumns: ['createdAt', 'fromStatus', 'toStatus', 'note', 'byName'], components: { Field: '/components/HistoryField#HistoryField' } },
    },
    // Payload's own column, named here because staff could PATCH it otherwise.
    system({ name: 'createdAt', type: 'date', index: true, admin: { disableBulkEdit: true, hidden: true } }),
  ],
}

// Who at IEC made the change. Advisers may not read `users`, so this gives them the name alone; a student never gets here
// (the field's read rule comes after its hooks). The loader asks once for each person, however long the history is.
const staffName: FieldHook = async ({ data, req }) => {
  const id = data?.byUser?.id ?? data?.byUser
  if (!id || !isCaseStaff(req)) return null
  const { docs } = await req.payloadDataLoader.find({ collection: 'users', where: { id: { equals: id } }, select: { name: true }, depth: 0, limit: 1, pagination: false, overrideAccess: true, req })
  return docs[0]?.name ?? null
}

// Written by the app only (C14).
export const ApplicationEvents: CollectionConfig = {
  slug: 'application-events',
  admin: { group: false, useAsTitle: 'toStatus' }, // seen on its application, not in the menu
  forceSelect: { byUser: true }, // `staffName` needs it
  access: { create: denyAll, read: staffOrOwn('application.student'), update: denyAll, delete: denyAll, readVersions: denyAll, unlock: denyAll },
  fields: [
    { name: 'application', type: 'relationship', relationTo: 'applications', maxDepth: 0 },
    { name: 'fromStatus', type: 'text', required: true },
    { name: 'toStatus', type: 'text', required: true },
    { name: 'byUser', type: 'relationship', relationTo: 'users', access: { read: caseStaffField }, admin: { hidden: true } }, // `byName` says who
    {
      name: 'byName',
      type: 'text',
      virtual: true,
      access: { read: caseStaffField },
      admin: { disableListFilter: true },
      hooks: { afterRead: [staffName] },
    },
    { name: 'byAccount', type: 'relationship', relationTo: 'accounts', maxDepth: 0, admin: { hidden: true } },
    { name: 'note', type: 'text', access: { read: caseStaffField } },
  ],
}
