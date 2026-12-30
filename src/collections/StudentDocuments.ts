import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { check, index } from '@payloadcms/db-postgres/drizzle/pg-core'
import {
  addDataAndFileToRequest,
  APIError,
  Forbidden,
  UnauthorizedError,
  type Access,
  type CollectionBeforeChangeHook,
  type CollectionBeforeOperationHook,
  type CollectionConfig,
  type Endpoint,
  type Field,
  type PayloadRequest,
  type Where,
} from 'payload'
import { accountId, denyAll, hasRole } from '../access'
import { post, refuseOtherPage, signedInStudent, tooMany } from '../accounts/endpoints'
import { askStudentName } from '../applications/label'
import { signInPath } from '../app/(frontend)/account/_lib/next'
import { isAdviser } from '../consultations/endpoints'
import { overLimit } from '../db/formRate'
import { requireTx } from '../db/tables'
import { MAX_BYTES, MAX_FILES } from '../documents/limits'
import { accessLog, dropDocuments, logAccess, type Actor } from '../documents/files'
import { documentsOn, removeNow } from '../documents/storage'
import type { StudentDocument } from '../payload-types'
import { UUID } from './SavedItems'

// Application papers and enrolment proof (PRD L1-26, doc 07 4.5, doc 06 C11). The file sits in S3 (src/documents/storage.ts);
// this row says whose it is and whether GuardDuty passed it. Nobody reads a file before the scan says clean, and every
// download link is written to `document_access_log`.

export const DOC_TYPES = ['passport_photo_page', 'transcript_or_certificate', 'english_test', 'cv', 'personal_statement', 'reference', 'enrolment_proof'] as const
export const SCAN = ['pending', 'clean', 'infected', 'rejected'] as const
const UUID_PDF = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.pdf$/i
const MAX_NAME = 200
const label = (docType: string) => docType.replaceAll('_', ' ').replace(/^./, (c) => c.toUpperCase())


const actorOf = (req: PayloadRequest): Actor => (req.user?.collection === 'users' ? { user: String(req.user.id) } : { account: String(accountId(req.user)) })
const studentId = (req: PayloadRequest) => ((req.user as { kind?: string } | null)?.kind === 'student' ? accountId(req.user) : null)
const isCaseStaff = (req: PayloadRequest) => hasRole(req.user, 'admin', 'adviser') // every Adviser sees every student (D-129)
const off = () => new APIError('Uploads are switched off for now.', 503)

// Rows: the student their own, Advisers and Admins all (D-129). Files (`isReadingStaticFile`): the same, and only once clean.
const read: Access = ({ req, isReadingStaticFile }): Where | boolean => {
  const clean: Where = { scanStatus: { equals: 'clean' } }
  if (isCaseStaff(req)) return isReadingStaticFile ? clean : true
  const id = studentId(req)
  if (!id) return false
  return isReadingStaticFile ? { and: [{ student: { equals: id } }, clean] } : { student: { equals: id } }
}
const create: Access = ({ req }) => documentsOn && (isCaseStaff(req) || Boolean(studentId(req)))

// The upload link (storage-s3's own endpoint) checks only who asks. This checks what they send, before S3 is asked for a
// link. The create below checks it all again: the receipt from this link binds only the name and the person.
export const guardUploadLink = (endpoints: Endpoint[]) => {
  const path = '/storage-s3-generate-signed-url'
  const at = endpoints.findIndex((e) => e.path === path)
  const original = at < 0 ? undefined : endpoints[at].handler
  const handler: Endpoint['handler'] = async (req) => {
    if (!documentsOn || !original) throw off()
    if (!req.user) throw new UnauthorizedError(req.t)
    refuseOtherPage(req)
    const student = studentId(req)
    if (!student && !(await isAdviser(req))) throw new Forbidden(req.t)
    // JSON, or the same JSON as text/plain: Payload's own admin upload sends it so, and Payload parses only the first.
    const type = req.headers.get('content-type')?.split(';')[0].trim()
    let data: unknown
    if (type === 'application/json') {
      await addDataAndFileToRequest(req)
      data = req.data
    } else if (type === 'text/plain') {
      data = await req.text!().then((text) => JSON.parse(text) as unknown).catch(() => null)
    } else throw new APIError('Send JSON.', 415)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new APIError('Invalid JSON.', 400)
    const { application, collectionSlug, docType, filename, mimeType, filesize } = data as Record<string, unknown>
    if (collectionSlug !== 'student-documents') throw new APIError('Not found.', 404)
    if (mimeType !== 'application/pdf' || typeof filename !== 'string' || !/\.pdf$/i.test(filename)) throw new APIError('Only PDF files can be uploaded.', 400)
    if (!Number.isSafeInteger(filesize) || (filesize as number) < 1 || (filesize as number) > MAX_BYTES) throw new APIError('A file can be 10 MB at most.', 413)
    if (await overLimit(req, '/storage-s3-generate-signed-url', { who: String(req.user.id), max: 60 })) return tooMany() // each link can fill 10 MB and start a scan
    // Said before the file travels. `onCreate` asks the same under its lock. Payload's own admin upload, and a page of ours
    // opened before this was here, name no application and hear it there.
    if (application !== undefined) refuseFile(typeof application === 'string' && UUID.test(application) ? await fileRoom(req.payload.db.drizzle, application) : undefined, student, docType)
    // Every stored file gets a random name: the person's own name goes in `originalName`, never into the storage key, and
    // Payload never has to rename a second "Proof.pdf" after it was uploaded under the first name (the row would then point
    // at no file). The answer carries the new name; Payload's admin upload takes it over. No `docPrefix`: the folder is ours.
    req.json = async () => ({ collectionSlug, filename: `${crypto.randomUUID()}.pdf`, mimeType, filesize })
    return original(req)
  }
  if (at < 0) endpoints.push({ path, method: 'post', handler })
  else endpoints[at] = { ...endpoints[at], handler }
}

const beforeOperation: CollectionBeforeOperationHook = ({ args, operation, req }) => {
  if (operation !== 'create') return args
  if (!req.user) throw new Forbidden(req.t) // as Payload's own rule would, before anything about the body
  if (!documentsOn) throw off()
  refuseOtherPage(req)
  // Only a file the browser put in S3 through our link: no upload through the server, no address to fetch, no copy.
  if (!(req.file as { clientUploadContext?: unknown } | undefined)?.clientUploadContext) throw new APIError('Upload the file through the upload link.', 400)
  return args
}

// What decides whether an application takes one more file.
type Room = { student_id: string | null; sent: boolean; closed: boolean; files: number; failed: boolean }
export const fileRoom = async (tx: Pick<Awaited<ReturnType<typeof requireTx>>, 'execute'>, application: string, lock = sql``) =>
  (
    await tx.execute<Room>(sql`
      SELECT student_id, submitted_at IS NOT NULL AS sent, closed_at IS NOT NULL AS closed, files, failed
      FROM applications, LATERAL (
        SELECT count(*)::int AS files, coalesce(bool_or(scan_status IN ('infected', 'rejected')), false) AS failed
        FROM student_documents WHERE application_id = applications.id) d
      WHERE id = ${application} ${lock}`)
  ).rows[0] as Room | undefined
// `student`: null for staff. Somebody else's application gets the answer of one that does not exist.
const refuseFile = (app: Room | undefined, student: unknown, docType: unknown) => {
  if (!app || (student && app.student_id !== student)) throw new APIError('Application not found.', 404)
  if (!app.student_id) throw new APIError('The student deleted their account, so nothing can be added.', 409)
  if (!DOC_TYPES.includes(docType as never)) throw new APIError('Choose what the file is.', 400) // before the field checks run
  const proof = docType === 'enrolment_proof'
  if (proof && !app.sent) throw new APIError('Enrolment proof can be added once the application is sent.', 409)
  if (app.closed && !(proof && !student)) throw new APIError('This application is closed. Only IEC staff can add enrolment proof to it.', 409)
  // After sending a student can delete only a file that failed the check.
  const room = !student || !app.sent ? 'Delete one first.' : app.failed ? 'Delete the file that did not pass the virus check first.' : 'Write to your adviser if this file is needed.'
  if (app.files >= MAX_FILES) throw new APIError(`An application can have ${MAX_FILES} files at most. ${room}`, 409)
}

// Every rule of a new document, under the account lock (then the application), so two uploads cannot both be the tenth and
// a delete of the account waits or wins. Values a student may not choose are set here (doc 07 4.10).
const onCreate: CollectionBeforeChangeHook<StudentDocument> = async ({ data, operation, req }) => {
  if (operation !== 'create') return data
  const tx = await requireTx(req)
  const application = typeof data.application === 'object' ? data.application?.id : data.application
  const notFound = new APIError('Application not found.', 404)
  if (typeof application !== 'string' || !UUID.test(application)) throw notFound
  const { rows: [owner] } = await tx.execute<{ student_id: string | null }>(sql`SELECT student_id FROM applications WHERE id = ${application}`)
  if (!owner) throw notFound
  await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${owner.student_id} FOR UPDATE`)
  const app = await fileRoom(tx, application, sql`FOR SHARE OF applications`)
  const student = studentId(req)
  refuseFile(app, student, data.docType)
  if (data.mimeType !== 'application/pdf' || !/\.pdf$/i.test(data.filename ?? '')) throw new APIError('Only PDF files can be uploaded.', 400)
  if (!UUID_PDF.test(data.filename ?? '')) throw new APIError('Upload the file through the upload link.', 400) // its random name
  if (!Number.isSafeInteger(data.filesize) || data.filesize! < 1 || data.filesize! > MAX_BYTES) throw new APIError('A file can be 10 MB at most.', 413)
  const name = (data.originalName ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim() || `${label(data.docType!)}.pdf`
  return {
    ...data,
    application,
    student: app!.student_id,
    originalName: name.slice(0, MAX_NAME),
    uploadedByUser: student ? null : String(req.user!.id),
    uploadedByAccount: student,
    scanStatus: 'pending',
    scannedAt: null,
    // Payload's admin shows these as an image in staff browsers: a caller's address there would be loaded by staff.
    thumbnailURL: null, // `url` Payload sets itself, from the file name
    width: null,
    height: null,
  }
}

// The one way to a file (T1-29). Payload asks the read rule above first; this writes the log, and the S3 handler after it
// answers with a link that lasts five minutes. Payload also calls the handlers while it makes a row: that is left alone.
type Handler = NonNullable<Exclude<CollectionConfig['upload'], boolean | undefined>['handlers']>[number]
const openFile = (async (req, { doc }) => {
  const notFound = () => Response.json({ errors: [{ message: 'Not found.' }] }, { status: 404 })
  if (!documentsOn) return notFound() // never the local disk
  const row = (doc as StudentDocument | undefined) ?? undefined
  const student = studentId(req)
  const staff = isCaseStaff(req) && (req.user as { _strategy?: string })._strategy === 'totp'
  const owner = typeof row?.student === 'object' ? row?.student?.id : row?.student
  if (!row || row.scanStatus !== 'clean' || !(staff || (student && owner === student))) return notFound()
  await logAccess(req.payload.db.drizzle, { document: String(row.id), student: owner ?? null, action: 'view', actor: actorOf(req) })
}) as Handler // Payload's type says void, but it passes on to the next handler for anything that is not a Response

// Payload asks every handler for a client upload's bytes while it reads the create request, before any hook runs: for a
// type it reads (an image) the S3 handler would fetch the pending, unscanned object, and a replayed receipt would fetch a
// clean one again. A PDF row needs no bytes, so for a create no handler may touch storage. Called on the built config,
// after the S3 plugin added its handler.
export const keepCreatesOffStorage = (collection: CollectionConfig) => {
  const upload = collection.upload as Exclude<CollectionConfig['upload'], boolean | undefined>
  upload.handlers = (upload.handlers ?? []).map(
    (handler) => (async (req, args) => (args.params.clientUploadContext ? new Response(null, { status: 200 }) : handler(req, args))) as Handler,
  )
}

// "Open" is a plain link, so a refusal would fill the window with JSON. A person who comes by a link or by hand is sent to
// their list of files, with one sentence, or to sign in; every other caller gets Payload's answer. Which refusal it was is
// not said, as in the JSON. A browser that names no Sec-Fetch-Mode is an older one. Called on the built config.
const isVisit = ({ headers }: PayloadRequest) => (headers.get('accept') ?? '').includes('text/html') && (headers.get('sec-fetch-mode') ?? 'navigate') === 'navigate'
export const answerBrowsers = ({ endpoints }: Pick<CollectionConfig, 'endpoints'>) => {
  const route = (endpoints || []).find((e) => e.path === '/file/:filename' && e.method === 'get')
  if (!route) throw new Error('the file route of student-documents was not found')
  const original = route.handler
  route.handler = async (req) => {
    if (!isVisit(req)) return original(req)
    try {
      const res = await original(req)
      if (res.status < 400) return res
    } catch (err) {
      if (!(err instanceof APIError) || err.status >= 500) req.payload.logger.error({ err }) // as Payload would
    }
    const staff = '/admin/collections/student-documents'
    const to = req.user
      ? req.user.collection === 'users' ? `${staff}?file=not-open` : '/account/documents?done=file-not-open'
      : req.searchParams.has('prefix') || req.searchParams.has('staff') ? staff : signInPath('/account/documents') // Payload's own links on staff screens carry a prefix, the one on the privacy screen `staff`
    return new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } })
  }
}

// Which of the student's own files still wait for their virus check. The open documents page asks again and again
// (account/_lib/ScanWatch.tsx), so it is one small read that is not logged or counted anywhere.
const waiting: Endpoint = {
  path: '/waiting',
  method: 'get',
  handler: async (req) => {
    const { id } = signedInStudent(req)
    const { rows } = await req.payload.db.drizzle.execute<{ id: string }>(sql`SELECT id FROM student_documents WHERE student_id = ${id} AND scan_status = 'pending'`)
    return Response.json({ waiting: rows.map((r) => r.id) }, { headers: { 'Cache-Control': 'private, no-store' } })
  },
}

// A student deletes their own file while the application is not sent, or one that failed the scan (there is nothing to
// keep). After sending, only an Adviser or Admin. Payload's own delete is closed for everyone (G12).
const remove = post('/:id/delete', async (req) => {
  if (!documentsOn) throw off()
  if (!req.user) throw new UnauthorizedError(req.t)
  refuseOtherPage(req)
  const student = studentId(req)
  if (!student && !(await isAdviser(req))) throw new Forbidden(req.t)
  const id = String(req.routeParams?.id)
  const notFound = new APIError('Not found.', 404)
  if (!UUID.test(id)) throw notFound
  const gone = await req.payload.db.drizzle.transaction(async (tx) => {
    const { rows: [first] } = await tx.execute<{ student_id: string | null }>(sql`SELECT student_id FROM student_documents WHERE id = ${id}`)
    if (!first) return null
    await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${first.student_id} FOR UPDATE`) // the account first, as everywhere
    const { rows: [doc] } = await tx.execute<{ student_id: string | null; sent: boolean; failed: boolean }>(sql`
      SELECT d.student_id, a.submitted_at IS NOT NULL AS sent, d.scan_status IN ('infected', 'rejected') AS failed
      FROM student_documents d LEFT JOIN applications a ON a.id = d.application_id WHERE d.id = ${id} FOR UPDATE OF d`)
    if (!doc || (student && doc.student_id !== student)) return null
    if (student && doc.sent && !doc.failed) throw new APIError('This application was sent, so the file stays. Write to your adviser if it has to go.', 409)
    const [key] = await dropDocuments(tx, sql`id = ${id}`, actorOf(req))
    await removeNow(req.payload, key) // throws: the row and the log are as before
    return true
  })
  if (!gone) throw notFound
  return Response.json({ message: 'The file was deleted.' })
})

// Rules Payload config cannot express (doc 07 4.5, 4.7). They land in the migration.
export const documentChecks: PostgresAdapter['afterSchemaInit'][number] = ({ schema, extendTable }) => {
  extendTable({
    table: schema.tables.student_documents,
    extraConfig: (t) => ({
      pending: index('student_documents_pending_idx').on(t.createdAt).where(sql`${t.scanStatus} = 'pending'`),
      oneUploader: check('student_documents_one_uploader_check', sql`num_nonnulls(${t.uploadedByUser}, ${t.uploadedByAccount}) <= 1`),
    }),
  })
  Object.assign(schema.tables, { document_access_log: accessLog })
  return schema
}

// Set by the hooks above or by the scan job, never from a request (doc 07 4.10).
const system = (field: object): Field => ({ ...field, access: { create: () => false, update: () => false }, admin: { readOnly: true } }) as Field
const person = (field: object): Field => ({ ...system(field), admin: { hidden: true, disableListColumn: true, disableListFilter: true } }) as Field // `StudentFile` shows who
const atCreate = (field: object): Field => ({ ...field, access: { update: () => false } }) as Field

export const StudentDocuments: CollectionConfig = {
  slug: 'student-documents',
  admin: {
    useAsTitle: 'originalName',
    listSearchableFields: ['originalName', 'studentName'],
    defaultColumns: ['originalName', 'docType', 'scanStatus', 'application', 'createdAt'],
    description: 'PDF only, 10 MB at most, 10 per application. A file opens only once the virus scan has passed, and every opening is logged.',
    components: { beforeListTable: ['/components/FileNotOpen#FileNotOpen'] },
  },
  disableBulkEdit: true,
  disableDuplicate: true,
  access: { create, read, update: denyAll, delete: denyAll, readVersions: denyAll, unlock: denyAll },
  upload: {
    disableLocalStorage: true, // also when the S3 adapter is off
    pasteURL: false, // the server never fetches an address someone typed
    crop: false,
    focalPoint: false,
    displayPreview: false, // the admin's preview would fetch the file and log a "view" nobody made
    // No `mimeTypes`: with a list Payload reads the whole file back from S3 before the scan (research/17 section 8).
    handlers: [openFile],
  },
  endpoints: [waiting, remove],
  hooks: {
    beforeOperation: [beforeOperation, askStudentName],
    beforeChange: [onCreate],
    // Payload fills `studentName` in after it has asked the field's own read rule.
    afterRead: [({ doc, req }) => (isCaseStaff(req) ? doc : { ...doc, studentName: undefined })],
    afterChange: [
      // The student from what `onCreate` set: `doc` is trimmed to the caller's `?select=`.
      async ({ data, doc, operation, req }) => {
        if (operation !== 'create') return
        await logAccess(await requireTx(req), { document: doc.id, student: data.student as string, action: 'upload', actor: actorOf(req) })
      },
    ],
  },
  fields: [
    // Not `required`: deleting the application would blank it rather than fail (G4). `onCreate` asks for it.
    atCreate({ name: 'application', type: 'relationship', relationTo: 'applications', maxDepth: 0, admin: { components: { Field: '/components/ApplicationBox#ApplicationBox' } } }),
    atCreate({
      name: 'docType',
      type: 'select',
      required: true,
      options: DOC_TYPES.map((value) => ({ value, label: label(value) })),
      admin: { components: { Cell: '/components/EnglishTest#KindCell', Description: '/components/EnglishTest#KindNote' } },
    }),
    atCreate({ name: 'originalName', type: 'text', maxLength: MAX_NAME, admin: { description: 'The name shown to the student, such as "Offer letter". The stored file gets a random name.' } }),
    // An Adviser may not read accounts, so Payload's boxes for the three people showed "Untitled - ID". This shows their names.
    { name: 'people', type: 'ui', admin: { components: { Field: '/components/StudentFile#StudentFile' }, disableListColumn: true } },
    // For the search and the column of the list. Nothing is stored: it is the name on the application.
    {
      name: 'studentName',
      type: 'text',
      label: 'Student',
      virtual: 'application.studentName',
      access: { read: ({ req }) => isCaseStaff(req), create: () => false, update: () => false },
      admin: { condition: () => false },
    },
    person({ name: 'student', type: 'relationship', relationTo: 'accounts', maxDepth: 0 }),
    system({ name: 'scanStatus', type: 'select', required: true, defaultValue: 'pending', options: [...SCAN] }),
    system({ name: 'scannedAt', type: 'date' }),
    { ...person({ name: 'uploadedByUser', type: 'relationship', relationTo: 'users', maxDepth: 0 }), access: { create: () => false, update: () => false, read: ({ req }) => isCaseStaff(req) } } as Field,
    person({ name: 'uploadedByAccount', type: 'relationship', relationTo: 'accounts', maxDepth: 0 }),
    // Payload's box on the file page makes a link of it, which opens nothing before the scan says clean. (Missing: not asked for.)
    { name: 'url', type: 'text', hooks: { afterRead: [({ data, value }) => ((data?.scanStatus ?? 'clean') === 'clean' ? value : null)] } },
    // Payload's own two take the date from the request, and the scan job sorts by `createdAt`.
    { ...system({ name: 'createdAt', type: 'date', index: true }), admin: { disableBulkEdit: true, hidden: true } } as Field,
    { ...system({ name: 'updatedAt', type: 'date', index: true }), admin: { disableBulkEdit: true, hidden: true } } as Field,
  ],
}
