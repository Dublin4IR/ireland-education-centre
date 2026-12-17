import { decodeUtf8, parseCsv } from './csv'
import { httpsUrl, notInFuture } from '../facts/fields'

// The fixed-column sheet of doc 06 section 7, as four CSV files. Everything is checked here, row by row,
// because Payload skips its own field checks on a draft.
export type Problem = { file: string; row: number; column: string; message: string }

export const FILES = ['partners.csv', 'campuses.csv', 'courses.csv', 'offerings.csv'] as const
type File = (typeof FILES)[number]

const COLUMNS: Record<File, string[]> = {
  'partners.csv': ['partner name', 'website', 'logo file name', 'source URL', 'checked on'],
  'campuses.csv': ['partner name', 'campus name', 'city', 'county', 'address', 'source URL', 'checked on'],
  'courses.csv': [
    'partner name', 'course title', 'level', 'subject', 'duration', 'mode', 'official course URL',
    'visa list status', 'list name', 'source URL', 'checked on',
  ],
  'offerings.csv': [
    'partner name', 'course title', 'campus name', 'intake month', 'intake year', 'fee non-EU (EUR)',
    'fee EU (EUR)', 'application deadline', 'source URL', 'checked on',
  ],
}

const norm = (s: string) => s.normalize('NFC').trim().replace(/\s+/g, ' ')
export const key = (s: string) => norm(s).toLowerCase()
export const slugify = (s: string) =>
  s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

const LEVELS: Record<string, string> = { "bachelor's": 'bachelor', "master's": 'master', diploma: 'diploma', 'short course': 'short' }
const MODES: Record<string, string> = { 'full-time': 'full_time', 'part-time': 'part_time', online: 'online' }
const VISA: Record<string, string> = { 'on list': 'on_list', 'not on list': 'not_on_list', 'adviser checks': 'adviser_checks' }

// Columns a course or offering needs before it can be published. Only the EU fee is optional (doc 06 section 7).
// 'list name' is needed only when the visa list status is "on list" (handled where it is checked).
const PUBLISH_NEEDS: Partial<Record<File, string[]>> = {
  'courses.csv': ['subject', 'duration', 'mode', 'visa list status'],
  'offerings.csv': ['application deadline'],
}
// Blank partner and campus cells are listed but never stop publishing.
const REPORT_ONLY: Partial<Record<File, string[]>> = {
  'partners.csv': ['logo file name'],
  'campuses.csv': ['city', 'county', 'address'],
}

type Data = Record<string, unknown>
export type PartnerSheet = {
  name: string
  row: number
  data: Data
  campuses: { name: string; row: number; data: Data }[]
  courses: { title: string; row: number; data: Data }[]
  offerings: { course: string; campus: string; year: number; month: number; row: number; data: Data }[]
}
// `skipped`: partners with a problem. They load nothing (one transaction per partner).
// `stop`: a problem that cannot be tied to one listed partner (missing file, bad heading, broken quotes, wrong
// number of cells, a child row whose partner is blank or not listed). Nothing at all loads then.
// `blanks`: empty cells a draft may have but a published record may not.
export type Sheet = { partners: PartnerSheet[]; skipped: string[]; problems: Problem[]; blanks: Problem[]; stop: boolean }

export const readSheet = (files: Partial<Record<File, string | Uint8Array>>, opts: { publish?: boolean } = {}): Sheet => {
  const problems: Problem[] = []
  const blanks: Problem[] = []
  let stop = false
  const partners = new Map<string, PartnerSheet>()
  const slugs = new Map<string, string>()
  const broken = new Set<string>()
  const pastDays = new Set<string>()
  let noPartners = false // partners.csv itself could not be read: its children would all say "not listed"

  for (const file of FILES) {
    const raw = files[file]
    if (raw === undefined) {
      problems.push({ file, row: 0, column: '', message: 'File is missing.' })
      stop = true
      if (file === 'partners.csv') noPartners = true
      continue
    }
    let records: string[][]
    try {
      records = parseCsv(typeof raw === 'string' ? raw : decodeUtf8(raw))
    } catch (e) {
      problems.push({ file, row: (e as { row?: number }).row ?? 0, column: '', message: (e as Error).message })
      stop = true
      if (file === 'partners.csv') noPartners = true
      continue
    }
    const head = (records[0] ?? []).map((h) => h.trim().toLowerCase())
    const twice = head.filter((h, i) => h !== '' && head.indexOf(h) !== i)
    for (const h of new Set(twice)) problems.push({ file, row: 1, column: h, message: 'This heading appears twice. Remove one of them.' })
    if (twice.length) {
      stop = true
      if (file === 'partners.csv') noPartners = true
      continue
    }
    const index = COLUMNS[file].map((c) => head.indexOf(c.toLowerCase()))
    COLUMNS[file].forEach((c, i) => index[i] < 0 && problems.push({ file, row: 1, column: c, message: 'Heading is missing.' }))
    if (index.some((i) => i < 0)) {
      stop = true
      if (file === 'partners.csv') noPartners = true
      continue
    }

    records.forEach((rec, n) => {
      if (n === 0) return
      const row = n + 1 // the spreadsheet row: the heading is row 1, blank rows and line breaks inside quotes included
      let owner = ''
      const bad = (column: string, message: string) => {
        problems.push({ file, row, column, message })
        if (owner) broken.add(owner)
        else stop = true // not tied to one listed partner
        return undefined
      }
      const cell = (column: string) => rec[index[COLUMNS[file].indexOf(column)]] ?? ''
      const get = (column: string): string => norm(cell(column))
      // A cell that starts like a formula would run when someone opens the sheet in a spreadsheet program.
      const text_ = (column: string, required = false): string | null | undefined => {
        const raw = cell(column)
        if (/^[\s]*[=+\-@]/.test(raw) || /^[\t\r]/.test(raw)) return bad(column, 'Starts like a spreadsheet formula (= + - @). Remove that character.')
        // Control, invisible and direction characters, and the replacement mark U+FFFD (a broken file). The address keeps its line breaks.
        if (/(?![\u200C\u200D])[\p{Cc}\p{Cf}\u2028\u2029\uFFFD]/u.test(column === 'address' ? raw.replace(/[\r\n]/g, '') : raw))
          return bad(column, 'Contains a control, invisible or replacement character. Retype the cell.')
        const v = norm(raw)
        return v === '' ? (required ? bad(column, 'Required.') : null) : v
      }
      const url = (column: string, required = false) => {
        const v = text_(column, required)
        if (!v) return v
        const ok = httpsUrl(v, { required } as never)
        return ok === true ? v : bad(column, String(ok))
      }
      const day = (column: string, required = false, past = false) => {
        const v = get(column)
        if (v === '') return required ? bad(column, 'Required.') : null
        const d = new Date(`${v}T12:00:00.000Z`)
        if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v)
          return bad(column, 'Write the date as YYYY-MM-DD, a real day.')
        if (past && !pastDays.has(v) && notInFuture(d, {} as never) !== true) return bad(column, 'The checked date cannot be in the future.')
        if (past) pastDays.add(v) // the date check is slow, and a sheet repeats few dates
        return d.toISOString()
      }
      const pick = (column: string, map: Record<string, string>, required = false) => {
        const v = text_(column, required)
        if (!v) return v
        const k = v.replace(/’/g, "'").toLowerCase()
        return Object.hasOwn(map, k) ? map[k] : bad(column, `Must be one of: ${Object.keys(map).join(', ')}.`)
      }
      const whole = (column: string, min: number, max: number) => {
        const v = get(column)
        const n = Number(v)
        return /^\d+$/.test(v) && n >= min && n <= max ? n : bad(column, `Enter a whole number from ${min} to ${max}.`)
      }
      const euro = (column: string, required = false) => {
        const v = get(column)
        if (v === '') return required ? bad(column, 'Required.') : null
        if (!/^(\d{1,3}(,\d{3})+|\d+)(\.\d{1,2})?$/.test(v)) return bad(column, 'Enter euro as 12500 or 12500.50.')
        const [whole_, frac = ''] = v.replace(/,/g, '').split('.')
        const cents = Number(whole_) * 100 + Number(frac.padEnd(2, '0'))
        return Number.isSafeInteger(cents) ? cents : bad(column, 'Too large.')
      }

      if (rec.every((x) => x.trim() === '')) return
      const beforeRow = problems.length
      if (rec.length !== head.length) {
        bad('', `Has ${rec.length} cells but the heading row has ${head.length}. Check for a missing or extra comma, or a quote that is not closed.`)
        return
      }
      // An opening quote in one row and a closing quote in the next would merge two rows: no line breaks, except in the address.
      for (const column of COLUMNS[file]) if (column !== 'address' && /[\r\n]/.test(cell(column))) bad(column, 'Contains a line break. Only the address may.')
      if (problems.length > beforeRow) return
      const before = problems.length
      const pName = text_('partner name', true)
      if (pName) owner = key(pName)
      const src = { sourceUrl: url('source URL', true), checkedOn: day('checked on', true, true) }
      const p: PartnerSheet | undefined = pName ? partners.get(key(pName)) : undefined

      const checkBlanks = () => {
        for (const column of REPORT_ONLY[file] ?? [])
          if (get(column) === '') blanks.push({ file, row, column, message: 'Blank. The record loads anyway.' })
        const needs = [...(PUBLISH_NEEDS[file] ?? [])]
        if (file === 'courses.csv' && get('visa list status').toLowerCase() === 'on list') needs.push('list name')
        for (const column of needs) {
          if (get(column) !== '') continue
          if (opts.publish) bad(column, 'Blank, and it is needed to publish.')
          else blanks.push({ file, row, column, message: 'Blank. The draft loads, but it cannot be published until this is filled in.' })
        }
      }

      if (file === 'partners.csv') {
        const data = { name: pName, slug: pName ? slugify(pName) : undefined, website: url('website', true), ...src }
        if (pName && !data.slug) bad('partner name', 'Needs at least one letter or digit.')
        if (pName && p) bad('partner name', 'This partner is listed twice.')
        const clash = data.slug ? slugs.get(data.slug) : undefined
        if (pName && clash && !p) {
          bad('partner name', `Gives the same web address name as "${clash}".`)
          broken.add(key(clash))
        }
        text_('logo file name') // read, checked, not loaded: logos are uploaded in /admin
        if (pName && !p) {
          // Registered even when this row has a problem, so its other rows are not all reported as "not listed".
          if (data.slug && !slugs.has(data.slug)) slugs.set(data.slug, pName)
          partners.set(key(pName), { name: pName, row, data, campuses: [], courses: [], offerings: [] })
        }
        checkBlanks()
        return
      }
      if (noPartners) return
      if (pName && !p) {
        owner = '' // a name that matches no listed partner cannot be tied to one
        bad('partner name', 'Not listed in partners.csv.')
      }
      if (!p) return

      if (file === 'campuses.csv') {
        const name = text_('campus name', true)
        const data = { name, city: text_('city'), county: text_('county'), address: text_('address'), ...src }
        if (name && p.campuses.some((c) => key(c.name) === key(name))) bad('campus name', 'This campus is listed twice for the partner.')
        if (problems.length === before && name) p.campuses.push({ name, row, data })
      } else if (file === 'courses.csv') {
        const title = text_('course title', true)
        const data = {
          title, slug: title ? slugify(title) : undefined,
          level: pick('level', LEVELS, true), subject: text_('subject'), duration: text_('duration'),
          mode: pick('mode', MODES), officialUrl: url('official course URL', true),
          visaStatus: pick('visa list status', VISA), visaListName: text_('list name'), ...src,
        }
        if (title && !data.slug) bad('course title', 'Needs at least one letter or digit.')
        const twin = p.courses.find((c) => key(c.title) === key(title ?? '') || (data.slug && c.data.slug === data.slug))
        if (title && twin) bad('course title', `Same title (or web address name) as "${twin.title}" at this partner.`)
        if (problems.length === before && title) p.courses.push({ title, row, data })
      } else {
        const course = text_('course title', true)
        const campus = text_('campus name', true)
        const year = whole('intake year', 2026, 2100)
        const month = whole('intake month', 1, 12)
        const data = {
          intakeMonth: month, intakeYear: year, feeNonEuCents: euro('fee non-EU (EUR)', true),
          feeEuCents: euro('fee EU (EUR)'), currency: 'EUR', applicationDeadline: day('application deadline'), ...src,
        }
        if (course && !p.courses.some((c) => key(c.title) === key(course))) bad('course title', 'No such course for this partner in courses.csv.')
        if (campus && !p.campuses.some((c) => key(c.name) === key(campus))) bad('campus name', 'No such campus for this partner in campuses.csv.')
        const twin = p.offerings.some((o) => key(o.course) === key(course ?? '') && key(o.campus) === key(campus ?? '') && o.year === year && o.month === month)
        if (twin) bad('intake month', 'This course, campus and intake is listed twice.')
        if (problems.length === before && course && campus && year && month) p.offerings.push({ course, campus, year, month, row, data })
      }
      checkBlanks()
    })
  }
  const skipped = [...partners.values()].filter((p) => broken.has(key(p.name))).map((p) => p.name)
  return { partners: [...partners.values()].filter((p) => !broken.has(key(p.name))), skipped, problems, blanks, stop }
}
