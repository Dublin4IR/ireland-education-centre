import { createLocalReq, type CollectionSlug, type Payload, type PayloadRequest, type Where } from 'payload'
import { key, type PartnerSheet, type Sheet } from './sheet'

type Doc = Record<string, unknown> & { id: string }
export type Counts = Record<'created' | 'updated' | 'unchanged', number>
// `notes` are report lines: what would change (old and new), blanks that kept a stored value, drafts that go live.
export type PartnerResult = { partner: string; counts: Counts; notes: string[]; error?: string }
export type Opts = { publish?: boolean; dryRun?: boolean }

// Anything from the sheet or the database can hold a line break or an invisible character; none may forge a
// report line or hide in it. The two joiners stay: Persian, Bengali and Hindi names need them.
export const clean = (s: string) => s.replace(/(?![\u200C\u200D])[\p{Cc}\p{Cf}\u2028\u2029]/gu, '¶')
const show = (v: unknown) => `"${v === null || v === undefined || v === '' ? '(empty)' : String(v)}"`
const isEmpty = (v: unknown) => v === null || v === undefined || v === ''
const LINKS = new Set(['partner', 'course', 'campus'])

// A short message for the report: never the SQL or its values (Payload and drizzle put both in the message).
const brief = (e: unknown) => {
  const err = e as { message?: string; cause?: { message?: string } }
  const msg = err.cause?.message ?? err.message ?? 'unknown error'
  return /^Failed query/i.test(msg) ? 'database error' : msg.split('\n')[0].slice(0, 200)
}

// One partner, one transaction. Goes through Payload's local API, so hooks and versions run.
const loadPartner = async (payload: Payload, p: PartnerSheet, { publish, dryRun }: Opts): Promise<PartnerResult> => {
  const counts: Counts = { created: 0, updated: 0, unchanged: 0 }
  const notes: string[] = []
  const txn = (await payload.db.beginTransaction())!
  const req: PayloadRequest = await createLocalReq({}, payload)
  req.transactionID = txn
  const status = publish ? { _status: 'published' } : {}
  // draft: true writes to the versions only, so a rerun without --publish cannot change what the public reads.
  const opts = { depth: 0, draft: !publish, overrideAccess: true, req } as const

  const find = async (collection: CollectionSlug, where: Where) =>
    (await payload.find({ collection, where, pagination: false, depth: 0, draft: true, overrideAccess: true, req })).docs as unknown as Doc[]

  const save = async (collection: CollectionSlug, file: string, row: number, label: string, existing: Doc | undefined, data: Record<string, unknown>): Promise<string> => {
    const at = `${file} row ${row} (${label})`
    try {
      if (!existing) {
        const doc = await payload.create({ collection, data: { ...data, ...status } as never, ...opts })
        counts.created++
        return doc.id as string
      }
      const send: Record<string, unknown> = { ...data, ...status }
      for (const [k, v] of Object.entries(data)) {
        if (isEmpty(v) && !isEmpty(existing[k])) {
          delete send[k] // a blank cell never clears a stored value
          notes.push(`KEPT ${at}: ${k} is blank in the sheet, stored value ${show(existing[k])} kept`)
        }
      }
      const changed = Object.entries(send).filter(([k, v]) => !LINKS.has(k) && String(existing[k] ?? '') !== String(v ?? ''))
      if (!changed.length) return (counts.unchanged++, existing.id)
      if (publish && existing._status !== 'published') notes.push(`GOES LIVE ${at}: its pending unpublished draft will be published`)
      for (const [k, v] of changed) if (k !== '_status') notes.push(`CHANGE ${at}: ${k} ${show(existing[k])} -> ${show(v)}`)
      await payload.update({ collection, id: existing.id, data: send as never, ...opts })
      counts.updated++
      return existing.id
    } catch (e) {
      throw new Error(`${at}: ${brief(e)}`, { cause: e })
    }
  }

  try {
    const found = await find('partners', { slug: { equals: p.data.slug } })
    const partnerId = await save('partners', 'partners.csv', p.row, p.name, found[0], p.data)

    const campuses = new Map((await find('campuses', { partner: { equals: partnerId } })).map((d) => [key(String(d.name)), d]))
    const campusIds = new Map<string, string>()
    for (const c of p.campuses)
      campusIds.set(key(c.name), await save('campuses', 'campuses.csv', c.row, c.name, campuses.get(key(c.name)), { ...c.data, partner: partnerId }))

    const courses = new Map((await find('courses', { partner: { equals: partnerId } })).map((d) => [String(d.slug), d]))
    const courseIds = new Map<string, string>()
    for (const c of p.courses)
      courseIds.set(key(c.title), await save('courses', 'courses.csv', c.row, c.title, courses.get(String(c.data.slug)), { ...c.data, partner: partnerId }))

    const ids = [...courseIds.values()]
    const old = ids.length ? await find('offerings', { course: { in: ids } }) : []
    const oldBy = new Map(old.map((d) => [`${d.course}|${d.campus}|${d.intakeYear}|${d.intakeMonth}`, d]))
    for (const o of p.offerings) {
      const course = courseIds.get(key(o.course))!
      const campus = campusIds.get(key(o.campus))!
      const label = `${o.course} at ${o.campus} ${o.year}-${String(o.month).padStart(2, '0')}`
      await save('offerings', 'offerings.csv', o.row, label, oldBy.get(`${course}|${campus}|${o.year}|${o.month}`), { ...o.data, course, campus })
    }
    // A dry run did all the work above inside the transaction, then undoes it.
    await (dryRun ? payload.db.rollbackTransaction(txn) : payload.db.commitTransaction(txn))
    return { partner: p.name, counts, notes }
  } catch (e) {
    await payload.db.rollbackTransaction(txn)
    return { partner: p.name, counts: { created: 0, updated: 0, unchanged: 0 }, notes: [], error: (e as Error).message }
  }
}

export const loadSheet = async (payload: Payload, sheet: Sheet, opts: Opts = {}): Promise<PartnerResult[]> => {
  if (sheet.stop) return []
  const out: PartnerResult[] = []
  for (const p of sheet.partners) out.push(await loadPartner(payload, p, opts))
  return out
}

export const report = (sheet: Sheet, results: PartnerResult[], opts: Opts): string => {
  const at = (p: { file: string; row: number; column: string }) => `${p.file}${p.row ? ` row ${p.row}` : ''}${p.column ? ` column "${p.column}"` : ''}`
  const lines: string[] = []
  for (const p of sheet.problems) lines.push(`PROBLEM ${at(p)}: ${p.message}`)
  for (const b of sheet.blanks) lines.push(`BLANK ${at(b)}: ${b.message}`)
  for (const name of sheet.skipped) lines.push(`SKIPPED ${name}: has problems above, nothing of it was loaded.`)
  for (const r of results) {
    for (const n of r.notes) lines.push(n)
    const c = r.counts
    lines.push(r.error ? `FAILED ${r.partner}: ${r.error} (nothing of it was loaded)` : `${opts.dryRun ? 'WOULD LOAD' : 'OK'} ${r.partner}: ${c.created} new, ${c.updated} changed, ${c.unchanged} unchanged`)
  }
  const done = results.filter((r) => !r.error).length
  const head = opts.dryRun ? ['DRY RUN: nothing was written.'] : []
  if (sheet.stop) head.push('NOTHING WAS LOADED: a problem above cannot be tied to one listed partner, so no partner was loaded.')
  else if (!opts.dryRun) head.push(done ? `Loaded as ${opts.publish ? 'PUBLISHED' : 'draft'}.` : 'Nothing was loaded.')
  return [...head, ...lines].map(clean).join('\n')
}

export const failed = (sheet: Sheet, results: PartnerResult[]) => sheet.stop || sheet.problems.length > 0 || results.some((r) => r.error)
