import { execFile } from 'node:child_process'
import path from 'node:path'
import { APIError } from 'payload'
import { QUESTIONS, type Answers } from '../applications/answers'
import type { StaffExport } from '../leads/person'
import type { PersonExport } from './exportPerson'

// The readable copy of the export (D-192). Typst, because PDFKit prints the words of an Arabic name in the wrong order.

export const PDF_SIGN_INS = 50 // was 100; 50 rows of sign-in tries made room for the files (M8), the JSON keeps more
export const PDF_MESSAGES = 200
export const PDF_QUOTES = 5
export const PDF_FILES = 10
export const PDF_CASES = 3 // beside an account, whose worst file leaves this much room; with no account, all that the JSON has

const when = new Intl.DateTimeFormat('en-IE', { dateStyle: 'long', timeStyle: 'short', timeZone: 'Europe/Dublin' })
const words = (key: string) => {
  const text = key.replace(/([A-Z])/g, ' $1').toLowerCase()
  return text[0].toUpperCase() + text.slice(1)
}
const choice = (value: unknown) => words(String(value).replaceAll('_', ' '))
const show = (value: unknown): string => {
  if (value === null || value === undefined || value === '') return 'Not given'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return String(value)
}
// Only for our own times: what the student typed is never read as one.
const time = (value: string | null) => (value ? when.format(new Date(value)) : show(value))

// The newest messages that fit in about 100 pages with the applications, and always the newest one. A line break counts as
// a line of 60 letters.
const size = (text: string) => text.length + 60 * text.split(/\r\n|[\n\r\u2028\u2029]/).length
const forPaper = (newest: PersonExport['messages']['newest'], applications: string[]) => {
  let room = applications.reduce((left, text) => left - size(text), 310_000)
  return newest.slice(0, PDF_MESSAGES).filter((m, i) => (room -= size(m.text)) >= 0 || i === 0)
}

type Section = { title: string; head: string[]; rows: string[][]; note?: string }

// Only in the staff file, and only when there is something: the person's own file has no room for them and cannot hold any.
const staffSections = ({ account, caseRecords, companyInvites }: StaffExport): Section[] => {
  const cases = account ? caseRecords.newest.slice(0, PDF_CASES) : caseRecords.newest
  return [
    {
      title: 'Short records of applications from a deleted account',
      head: ['Sent', 'Closed', 'Outcome', 'Record'],
      rows: cases.map((c) => [time(c.sentAt), time(c.closedAt), choice(c.outcome ?? 'none'), `${c.studentName}, ${c.studentEmail}\n${c.university}: ${c.course}, ${c.campus}, ${c.intakeMonth}/${c.intakeYear}`]),
      ...(caseRecords.total > cases.length ? { note: `The newest ${cases.length} of ${caseRecords.total}. The JSON file lists more.` } : {}),
    },
    { title: 'Invitations to a company, not used', head: ['Company', 'Role', 'Since'], rows: companyInvites.map((i) => [i.company, choice(i.role), time(i.since)]) },
  ].filter((s) => s.rows.length)
}

// Built from the same object as the JSON. A new account field shows up by itself; a new list needs a section here.
// The staff file (src/leads/person.ts) is the same object with more in it, and may have no account.
export const sections = (data: PersonExport | StaffExport): Section[] => {
  const { account, savedItems, consultations, applications, documents, messages, quoteRequests, signups, companies, sessions, signIns } = data
  const staffOnly = 'caseRecords' in data ? staffSections(data) : []
  const aboutApplications = applications.flatMap(({ answers, history, ...facts }, i): Section[] => [
    {
      title: `Application ${i + 1}: ${facts.course}`,
      head: ['What', 'Value'],
      rows: [
        ...Object.entries(facts).map(([key, value]) => [words(key), key.endsWith('At') ? time(value as string | null) : show(value)]),
        ...(Object.keys(QUESTIONS) as (keyof Answers)[]).map((key) => [
          QUESTIONS[key].label,
          (key === 'englishTest' || key === 'payment') && answers[key] ? choice(answers[key]) : show(answers[key]),
        ]),
      ],
    },
    {
      title: `Application ${i + 1}: history`,
      head: ['When', 'From', 'To', 'By', 'Note'],
      rows: history.map((e) => [time(e.at), e.from, e.to, e.by, show(e.note)]),
    },
  ])
  // Names only, the newest few: the PDF was near its 2.5 MB budget before (test/perf.export.test.ts), and the applications
  // can leave no room in the messages to take it from. The JSON file lists every one.
  const files: Section = {
    title: 'Documents you uploaded or IEC added (names only)',
    head: ['Uploaded', 'Kind', 'By', 'Check', 'Name'],
    rows: documents.slice(0, PDF_FILES).map((f) => [time(f.uploadedAt), choice(f.kind), f.uploadedBy === 'IEC' ? 'IEC' : 'You', choice(f.check), show(f.name)]),
    ...(documents.length > PDF_FILES ? { note: `The newest ${PDF_FILES} of ${documents.length}. The JSON file lists all.` } : {}),
  }
  const shown = forPaper(messages.newest, [...files.rows.flat(), ...staffOnly.flatMap((s) => s.rows.flat()), ...aboutApplications.flatMap((s) => s.rows.flat()), ...quoteRequests.newest.slice(0, PDF_QUOTES).flatMap((q) => [q.companyName, q.contactName, q.topicOther ?? q.topic, q.status, q.message ?? ''])])
  const all: Section[] = [
    { title: 'Your account', head: ['What', 'Value'], rows: Object.entries(account ?? {}).map(([key, value]) => [words(key), /(At|After)$/.test(key) ? time(value as string | null) : show(value)]) },
    {
      title: 'Saved courses and scholarships',
      head: ['Kind', 'Title', 'Saved'],
      rows: savedItems.map((s) => [words(s.kind), s.title ?? 'No longer offered', time(s.savedAt)]),
    },
    {
      title: 'Consultations',
      head: ['Starts', 'Minutes', 'Adviser', 'Booked', 'Booked by', 'Withdrawn by IEC'],
      rows: consultations.map((c) => [time(c.startsAt), String(c.lengthMinutes), show(c.adviserName), time(c.bookedAt), c.bookedByStaff ? 'IEC staff' : 'You', c.withdrawnAt ? time(c.withdrawnAt) : 'No']),
    },
    ...(aboutApplications.length ? aboutApplications : [{ title: 'Applications', head: ['What', 'Value'], rows: [] }]),
    {
      title: 'Messages',
      head: ['Sent', 'From', 'Read', 'Text'],
      rows: shown.map((m) => [time(m.sentAt), m.from === 'you' ? 'You' : `${m.senderName ?? 'Staff'} (IEC)`, m.readAt ? time(m.readAt) : 'No', m.text]),
      ...(messages.total > shown.length ? { note: `The newest ${shown.length} of ${messages.total}. The JSON file lists more.` } : {}),
    },
    // Step 4 of doc 07 7.2, like the messages. Only for a company person, so the student's file, which is near its size budget, does not grow.
    ...(companies.length ? [{ title: 'Companies', head: ['Company', 'Role', 'Since'], rows: companies.map((c) => [c.company, choice(c.role), time(c.since)]) }] : []),
    files, // step 6 of doc 07 7.2
    // Step 7 of doc 07 7.2, after the companies and the papers.
    {
      title: 'Quote requests you sent',
      head: ['Sent', 'Company', 'Contact', 'Team size', 'Topic', 'Status', 'Text'], // the message last: that column is the wide one
      rows: quoteRequests.newest.slice(0, PDF_QUOTES).map((q) => [time(q.createdAt), q.companyName, q.contactName, show(q.teamSize), q.topicOther ?? q.topic, words(q.status), show(q.message)]),
      ...(quoteRequests.total > Math.min(PDF_QUOTES, quoteRequests.newest.length) ? { note: `The newest ${Math.min(PDF_QUOTES, quoteRequests.newest.length)} of ${quoteRequests.total}. The JSON file lists more.` } : {}),
    },
    {
      title: 'News sign-ups',
      head: ['Signed up', 'List', 'Email confirmed', 'Marketing emails'],
      rows: signups.map((s) => [time(s.createdAt), `List ${s.pillar}`, time(s.confirmedAt), show(s.marketingConsent)]),
    },
    { title: 'Sessions', head: ['Signed in', 'Ends'], rows: sessions.map((s) => [time(s.createdAt), time(s.expiresAt)]) },
    {
      title: 'Sign-ins',
      head: ['When', 'Password accepted'],
      rows: signIns.newest.slice(0, PDF_SIGN_INS).map((s) => [time(s.at), show(s.success)]),
      ...(signIns.total > PDF_SIGN_INS ? { note: `The newest ${PDF_SIGN_INS} of ${signIns.total}. The JSON file lists more.` } : {}),
    },
    ...staffOnly,
  ]
  return account ? all : all.filter((s) => s.rows.length) // with no account most lists can only be empty
}

// The person's data arrives as JSON input and is only ever printed, never read as Typst code.
// Text longer than an id (36) without a space, such as a long email address, may break anywhere, or it would run off the page.
// Latin only: in other scripts the added breaks spoil long Chinese lines and split Bengali letters.
const TEMPLATE = `
#let d = json(bytes(sys.inputs.data))
#set document(title: "Your data at Ireland Education Centre")
#set page(paper: "a4", margin: 2cm, numbering: "1 / 1")
#set text(lang: "en", region: "IE", size: 10pt, font: ("Noto Sans", "Noto Sans Bengali", "Noto Sans Devanagari", "Noto Sans Arabic", "Noto Sans SC"))
#show regex("[!-~]{37,}"): it => it.text.clusters().join(sym.zws)
#show heading: set block(above: 1.6em, below: 0.8em)
#title()
Made on #d.made (Irish time).

#d.privacy

This is the readable copy. The JSON file holds the same data exactly as stored: look there if a letter shows as an empty box.
#for s in d.sections [
  = #s.title
  #if s.rows.len() == 0 [None.] else {
    table(
      columns: if s.head.last() in ("Value", "Text", "Note", "Name", "Record") { s.head.slice(0, -1).map(_ => 1fr) + (3fr,) } else { s.head.map(_ => 1fr) },
      stroke: 0.5pt + luma(180),
      fill: (_, y) => if y == 0 { luma(235) },
      table.header(..s.head.map(h => [#h])),
      ..s.rows.flatten(),
    )
  }
  #if "note" in s [#s.note]
]
`

// A new process for each PDF (see makePdf.mjs). It gets none of our settings or keys, and it ends with the personal data in it.
export const exportPdf = (data: PersonExport | StaffExport): Promise<Buffer<ArrayBuffer>> =>
  new Promise((resolve, reject) => {
    const child = execFile(
      process.execPath,
      [path.join(process.cwd(), 'src/accounts/makePdf.mjs')],
      // LD_LIBRARY_PATH: where a host may keep Node's own libraries.
      { encoding: 'buffer', env: { NODE_ENV: process.env.NODE_ENV, LD_LIBRARY_PATH: process.env.LD_LIBRARY_PATH }, timeout: 15_000, killSignal: 'SIGKILL', maxBuffer: 4_500_000 },
      (error, pdf) => {
        if (!error) return resolve(pdf as Buffer<ArrayBuffer>)
        // Not `error` itself: its message repeats what Typst printed, which can hold the person's data.
        console.error(`accounts: the PDF process failed (code ${error.code}, signal ${error.signal})`)
        reject(new APIError('The PDF could not be made. Please download the JSON file instead.', 500, undefined, true))
      },
    )
    child.stdin!.on('error', () => {}) // it died before reading: the callback above answers
    child.stdin!.end(JSON.stringify({ template: TEMPLATE, data: { made: time(data.exportedAt), privacy: data.privacyInformation, sections: sections(data) } }))
  })

// The answer with the file: made on the spot, kept nowhere.
export const fileAnswer = async (data: PersonExport | StaffExport, format: 'json' | 'pdf', name: string) =>
  new Response(format === 'json' ? JSON.stringify(data, null, 2) : await exportPdf(data), {
    headers: {
      'Content-Type': `application/${format}`,
      'Content-Disposition': `attachment; filename="${name}-${data.exportedAt.slice(0, 10)}.${format}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
