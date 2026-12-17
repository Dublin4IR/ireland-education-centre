import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseCsv } from '../src/load/csv'
import { dbTarget } from '../src/load/guard'
import { report } from '../src/load/run'
import { readSheet } from '../src/load/sheet'
import { campusRow, courseRow, csv, files, HEAD, join, offeringRow, partnerRow, simple } from './load.helpers'

describe('csv', () => {
  it('reads quotes, commas, line breaks, CRLF and accents', () => {
    const text = 'a,b,c\r\n"x, y","say ""hi""","line1\nline2"\r\nÉcole,naïve,日本\r\n'
    expect(parseCsv(text)).toEqual([['a', 'b', 'c'], ['x, y', 'say "hi"', 'line1\nline2'], ['École', 'naïve', '日本']])
  })
  it('drops a byte-order mark, keeps blank lines (as rows) and empty cells', () => {
    expect(parseCsv('\uFEFFa,b\n\n,x\n,\n')).toEqual([['a', 'b'], [''], ['', 'x'], ['', '']])
  })
  it('refuses a quote that never closes', () => {
    expect(() => parseCsv('a\n"open')).toThrow(/never closed/)
  })
})

const problems = (rows: Parameters<typeof files>[0]) => readSheet(files(rows)).problems
const base = () => simple('Zed College')

describe('sheet checks', () => {
  it('accepts a clean sheet', () => {
    const s = readSheet(files(base()))
    expect(s.problems).toEqual([])
    expect(s.partners[0].offerings[0].data).toMatchObject({ feeNonEuCents: 1250000, intakeMonth: 9, currency: 'EUR' })
  })
  it('reads a BOM on the first heading and accents in names', () => {
    const f = files({ partners: [partnerRow('Café Université')] })
    f['partners.csv'] = '\uFEFF' + f['partners.csv']
    const s = readSheet(f)
    expect(s.problems).toEqual([])
    expect(s.partners[0].data.slug).toBe('cafe-universite')
  })
  it('names file, row, column for a missing source link and a missing date', () => {
    const r = courseRow('Zed College', 'Course 0')
    r[9] = ''
    r[10] = ''
    const p = problems({ ...base(), courses: [r] })
    expect(p).toContainEqual({ file: 'courses.csv', row: 2, column: 'source URL', message: 'Required.' })
    expect(p).toContainEqual({ file: 'courses.csv', row: 2, column: 'checked on', message: 'Required.' })
  })
  it('refuses month 13, month 0 and a year out of range', () => {
    for (const m of ['13', '0', 'Sept']) {
      const p = problems({ ...base(), offerings: [offeringRow('Zed College', 'Course 0', 'Main', m)] })
      expect(p.map((x) => x.column)).toContain('intake month')
    }
    const r = offeringRow('Zed College', 'Course 0')
    r[4] = '2025'
    expect(problems({ ...base(), offerings: [r] }).map((x) => x.column)).toContain('intake year')
  })
  it('refuses an unknown campus, an unknown course and an unknown partner', () => {
    const p = problems({ ...base(), offerings: [offeringRow('Zed College', 'Course 0', 'Nowhere'), offeringRow('Zed College', 'Nope'), offeringRow('Ghost', 'Course 0')] })
    expect(p.map((x) => `${x.row}:${x.column}`)).toEqual(['2:campus name', '3:course title', '4:partner name'])
  })
  it('refuses spreadsheet formulas, in any text cell', () => {
    for (const bad of ['=HYPERLINK("http://x")', '+1+1', '-2+3', '@SUM(A1)', '  =1']) {
      const r = campusRow('Zed College')
      r[2] = bad
      expect(problems({ ...base(), campuses: [r] })).toContainEqual(expect.objectContaining({ file: 'campuses.csv', row: 2, column: 'city' }))
    }
  })
  it('refuses javascript:, data:, http: and other non-https links', () => {
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'http://p.test.invalid', 'https://', 'https://a b.test.invalid', 'JAVASCRIPT:alert(1)']) {
      const r = partnerRow('Zed College')
      r[1] = bad
      const r2 = courseRow('Zed College', 'Course 0')
      r2[6] = bad
      expect(problems({ ...base(), partners: [r] }).map((x) => x.column)).toContain('website')
      expect(problems({ ...base(), courses: [r2] }).map((x) => x.column)).toContain('official course URL')
    }
  })
  it('refuses bad dates, future dates and bad money', () => {
    const r = offeringRow('Zed College', 'Course 0')
    r[7] = '2027-02-30'
    r[9] = '2999-01-01'
    r[5] = '12.505'
    r[6] = '-5'
    const cols = problems({ ...base(), offerings: [r] }).map((x) => x.column)
    expect(cols).toEqual(expect.arrayContaining(['application deadline', 'checked on', 'fee non-EU (EUR)', 'fee EU (EUR)']))
  })
  it('refuses the same course title twice at one partner, but allows it at two', () => {
    const dup = problems({ ...base(), courses: [courseRow('Zed College', 'Course 0'), courseRow('Zed College', ' course  0 ')] })
    expect(dup).toContainEqual(expect.objectContaining({ file: 'courses.csv', row: 3, column: 'course title' }))
    const two = readSheet(files({ partners: [partnerRow('A'), partnerRow('B')], courses: [courseRow('A', 'Same'), courseRow('B', 'Same')] }))
    expect(two.problems).toEqual([])
  })
  it('refuses a missing file, a missing heading and an unclosed quote', () => {
    const f = files(base())
    expect(readSheet({ 'partners.csv': f['partners.csv'] }).problems.map((x) => x.file)).toEqual(['campuses.csv', 'courses.csv', 'offerings.csv'])
    expect(readSheet({ ...f, 'campuses.csv': csv(HEAD.campuses.slice(1)) }).problems[0]).toMatchObject({ file: 'campuses.csv', row: 1, column: 'partner name' })
    expect(readSheet({ ...f, 'courses.csv': 'a\n"x' }).problems[0].message).toMatch(/never closed/)
  })
  it('a partner with any bad row is skipped as a whole; the others stay', () => {
    const bad = simple('Bad College')
    bad.offerings = [offeringRow('Bad College', 'Course 0', 'Main', '13')]
    const s = readSheet(files({ partners: [...bad.partners!, ...base().partners!], campuses: [...bad.campuses!, ...base().campuses!], courses: [...bad.courses!, ...base().courses!], offerings: [...bad.offerings, ...base().offerings!] }))
    expect(s.skipped).toEqual(['Bad College'])
    expect(s.partners.map((p) => p.name)).toEqual(['Zed College'])
  })
  it('checks the logo file name cell too', () => {
    const r = partnerRow('Zed College')
    r[2] = '=cmd|x'
    expect(problems({ ...base(), partners: [r] })).toContainEqual(expect.objectContaining({ column: 'logo file name' }))
  })
})

describe('csv strictness and row numbers', () => {
  it('refuses text after a closing quote, so two rows cannot merge', () => {
    expect(() => parseCsv('a,b\n"x"y,z\n')).toThrow(/closing quote/)
    expect(() => parseCsv('a,b\n"x" ,z\n')).toThrow(/closing quote/)
    expect(() => parseCsv('a,b\n"x"\n"y"z\n')).toThrow(/Row 3/)
    expect(parseCsv('a,b\n"x""y",z\n')).toEqual([['a', 'b'], ['x"y', 'z']])
  })
  it('keeps blank lines as rows so numbers match the spreadsheet', () => {
    expect(parseCsv('a,b\n\n1,2\n').map((r) => r.join('|'))).toEqual(['a|b', '', '1|2'])
  })
  it('reports the spreadsheet row, also after blank rows and a quoted line break', () => {
    const f = files(base())
    f['campuses.csv'] = csv(HEAD.campuses, ['Zed College', 'Main', 'Dublin', 'Dublin', 'two\nlines', 'https://src.test.invalid/x', '2026-12-01']) + '\n' +
      csv(Object.assign(campusRow('Zed College', 'Second'), { 2: '=bad' }) as string[])
    const p = readSheet(f).problems
    expect(p).toEqual([expect.objectContaining({ file: 'campuses.csv', row: 4, column: 'city' })])
  })
  it('refuses a row with the wrong number of cells, and stops the whole load', () => {
    const f = files(base())
    f['courses.csv'] += 'Zed College,Short row\n'
    const s = readSheet(f)
    expect(s.problems).toContainEqual(expect.objectContaining({ file: 'courses.csv', row: 3, message: expect.stringContaining('cells') }))
    expect(s.stop).toBe(true)
  })
  it('refuses a Windows-1252 file with a plain message, and stops the whole load', () => {
    const f: Record<string, string | Uint8Array> = { ...files(base()) }
    f['partners.csv'] = Buffer.from(csv(HEAD.partners, partnerRow('Café College')), 'latin1')
    const s = readSheet(f)
    expect(s.problems).toEqual([expect.objectContaining({ file: 'partners.csv', message: expect.stringMatching(/UTF-8/) })])
    expect(s.stop).toBe(true)
  })
  it('reads real UTF-8 bytes with a BOM', () => {
    const f: Record<string, string | Uint8Array> = { ...files({}) }
    f['partners.csv'] = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(csv(HEAD.partners, partnerRow('Café College')))])
    const s = readSheet(f)
    expect(s.problems).toEqual([])
    expect(s.partners[0].name).toBe('Café College')
  })
})

describe('what stops the whole load, and what skips one partner', () => {
  const two = () => ({ ...join(simple('Good College'), simple('Other College')) })
  it('a missing file, a bad heading, an unclosed quote stop everything', () => {
    const f = files(two())
    expect(readSheet({ ...f, 'offerings.csv': undefined }).stop).toBe(true)
    expect(readSheet({ ...f, 'campuses.csv': csv(HEAD.campuses.slice(1)) }).stop).toBe(true)
    expect(readSheet({ ...f, 'courses.csv': 'a\n"x' }).stop).toBe(true)
  })
  it('a child row with a blank, mistyped or formula partner name stops everything', () => {
    for (const name of ['', 'Gud College', '=1+1']) {
      const rows = two()
      rows.courses = [...rows.courses!, courseRow(name, 'Extra')]
      expect(readSheet(files(rows)).stop, `name "${name}"`).toBe(true)
    }
  })
  it('a bad partner row with a readable name skips only that partner, with one problem line', () => {
    const rows = two()
    rows.partners![1][1] = 'javascript:x'
    const s = readSheet(files(rows))
    expect(s.stop).toBe(false)
    expect(s.skipped).toEqual(['Other College'])
    expect(s.problems).toHaveLength(1)
    expect(s.partners.map((p) => p.name)).toEqual(['Good College'])
  })
  it('a partner name that is unreadable stops everything', () => {
    const rows = two()
    rows.partners![1][0] = '=cmd'
    expect(readSheet(files(rows)).stop).toBe(true)
  })
})

describe('list checks and blanks', () => {
  it('refuses constructor and __proto__ as level, mode or visa status', () => {
    for (const bad of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
      for (const [i, column] of [[2, 'level'], [5, 'mode'], [7, 'visa list status']] as const) {
        const r = courseRow('Zed College', 'Course 0')
        r[i] = bad
        expect(problems({ ...base(), courses: [r] }).map((x) => x.column), `${bad} in ${column}`).toContain(column)
      }
    }
  })
  it('without publish a blank is listed; with publish it skips the partner; the EU fee may stay blank', () => {
    const rows = base()
    rows.courses![0][3] = '' // subject
    rows.offerings![0][7] = '' // deadline
    const draft = readSheet(files(rows))
    expect(draft.problems).toEqual([])
    expect(draft.blanks.map((b) => `${b.file}:${b.column}`).sort()).toEqual(['courses.csv:subject', 'offerings.csv:application deadline', 'partners.csv:logo file name'])
    expect(draft.partners).toHaveLength(1)
    const live = readSheet(files(rows), { publish: true })
    expect(live.problems.map((x) => x.column).sort()).toEqual(['application deadline', 'subject'])
    expect(live.skipped).toEqual(['Zed College'])
    const eu = base() // fee EU is blank in the base rows
    expect(readSheet(files(eu), { publish: true }).problems).toEqual([])
  })
  it('every blank column of a course and an offering other than the EU fee is caught', () => {
    for (const i of [3, 4, 5, 7, 8]) {
      const rows = base()
      rows.courses![0][i] = ''
      expect(readSheet(files(rows), { publish: true }).skipped, `courses column ${i}`).toEqual(['Zed College'])
    }
  })
})

describe('round three', () => {
  const sheet = () => readSheet(files(base()))
  it('a stored value with a line break or control character cannot forge a report line', () => {
    const evil = 'x"\nOK Probe Real College: 4 new\u2028OK again\u202E\u0007'
    const out = report(sheet(), [{ partner: `P\n${evil}`, counts: { created: 0, updated: 1, unchanged: 0 }, notes: [`CHANGE a row 2 (n): city "old" -> "${evil}"`] }], {})
    expect(out.split('\n').filter((l) => /^OK Probe|^OK again/.test(l))).toEqual([])
    expect(out).toMatch(/city "old" -> "x"¶OK Probe Real College: 4 new¶OK again¶¶"/)
    expect(out.split('\n').filter((l) => !l.startsWith('BLANK'))).toHaveLength(3) // head line, the change line, the result line: no extra lines
  })
  it('keeps the joiners that Persian, Bengali and Hindi names need', () => {
    for (const name of ['می\u200Cخواهم College', 'क्\u200Dष College', 'ক্\u200Cষ College']) {
      const s = readSheet(files({ partners: [partnerRow(name)] }))
      expect(s.problems.filter((p) => p.file === 'partners.csv'), name).toEqual([])
    }
  })
  it('refuses invisible, direction and replacement characters and control characters in a cell', () => {
    for (const bad of ['a\u200Bb', 'a\u202Eb', 'a\u2028b', 'a\uFFFDb', 'a\u0007b', 'a\u0000b', 'a\tb', 'a\u00ADb']) {
      const r = campusRow('Zed College')
      r[2] = bad
      expect(problems({ ...base(), campuses: [r] }).map((x) => x.column), JSON.stringify(bad)).toContain('city')
    }
  })
  it('refuses a line break in any cell except the address, so an open quote cannot merge two rows', () => {
    const f = files(base())
    // row 2 opens a quote that only closes in row 3: both courses would silently become one
    f['courses.csv'] = f['courses.csv'].replace('Course 0,', '"Course 0,') + f['courses.csv'].split('\n')[1].replace('Course 0', 'Course 0"') + '\n'
    const s = readSheet(f)
    expect(s.problems.length).toBeGreaterThan(0)
    expect(s.stop).toBe(true)
    const r = campusRow('Zed College')
    r[2] = 'Dub\nlin'
    expect(problems({ ...base(), campuses: [r] }).map((x) => x.column)).toContain('city')
    r[2] = 'Dublin'
    r[4] = 'Line one\nLine two' // the address keeps its line breaks
    expect(problems({ ...base(), campuses: [r] })).toEqual([])
  })
  it('the same heading twice is a problem', () => {
    const f = files(base())
    f['courses.csv'] = f['courses.csv'].replace('subject,', 'subject,Subject,').replace(/\n(.*)/, (_m, rest) => `\n${rest.replace('Data,', 'Data,Data,')}`)
    const s = readSheet(f)
    expect(s.problems).toContainEqual(expect.objectContaining({ file: 'courses.csv', row: 1, column: 'subject' }))
    expect(s.stop).toBe(true)
  })
  it('a blank list name stops publishing only when the visa list status is "on list"', () => {
    for (const [status, stops] of [['on list', true], ['adviser checks', false], ['not on list', false]] as const) {
      const rows = base()
      rows.courses![0][7] = status
      rows.courses![0][8] = ''
      const s = readSheet(files(rows), { publish: true })
      expect(s.skipped.length, status).toBe(stops ? 1 : 0)
    }
    const rows = base()
    rows.courses![0][7] = 'on list'
    rows.courses![0][8] = ''
    expect(readSheet(files(rows)).blanks.map((b) => b.column)).toContain('list name')
    rows.courses![0][7] = 'adviser checks'
    expect(readSheet(files(rows)).blanks.map((b) => b.column)).not.toContain('list name')
  })
  it('blank partner and campus cells are listed as BLANK but never stop publishing', () => {
    const rows = base()
    rows.campuses![0][2] = ''
    rows.campuses![0][3] = ''
    rows.campuses![0][4] = ''
    const s = readSheet(files(rows), { publish: true })
    expect(s.problems).toEqual([])
    expect(s.partners).toHaveLength(1)
    expect(s.blanks.map((b) => `${b.file}:${b.column}`).sort()).toEqual(['campuses.csv:address', 'campuses.csv:city', 'campuses.csv:county', 'partners.csv:logo file name'])
  })
  it('the fake sheet in test/sheet passes with --publish', () => {
    const read = (f: string) => readFileSync(`test/sheet/${f}`, 'utf8')
    const s = readSheet({ 'partners.csv': read('partners.csv'), 'campuses.csv': read('campuses.csv'), 'courses.csv': read('courses.csv'), 'offerings.csv': read('offerings.csv') }, { publish: true })
    expect(s.problems).toEqual([])
    expect(s.partners).toHaveLength(2)
  })
})

describe('database guard', () => {
  const NONE = { PGHOST: '', PGPORT: '', PGDATABASE: '', PGUSER: '' }
  const env = (e: Record<string, string> = {}) => Object.entries({ ...NONE, ...e }).forEach(([k, v]) => vi.stubEnv(k, v))
  afterEach(() => vi.unstubAllEnvs())

  it('allows this computer and prints what pg resolves, not the password', () => {
    env()
    expect(dbTarget('postgres://u:secret@127.0.0.1:54330/iec', false)).toBe('127.0.0.1:54330/iec')
    expect(dbTarget('postgres://u:secret@localhost/iec', false)).toBe('localhost:5432/iec')
    expect(dbTarget('postgres:///iec', false)).toBe('localhost:5432/iec')
    expect(dbTarget('postgres://u:s@127.0.0.1/iec?port=6543', false)).toBe('127.0.0.1:6543/iec')
    expect(dbTarget('postgres://u:s@/iec?host=/var/run/postgresql', false)).toBe('/var/run/postgresql:5432/iec')
  })
  it('judges the host pg really uses: query parameters', () => {
    env()
    expect(() => dbTarget('postgres://u:s@localhost/iec?host=db.remote.invalid', false)).toThrow(/db\.remote\.invalid:5432\/iec/)
    expect(() => dbTarget('postgres://u:s@127.0.0.1:5432/iec?host=db.remote.invalid&port=6543', false)).toThrow(/db\.remote\.invalid:6543/)
    expect(() => dbTarget('postgres:///iec?host=db.remote.invalid', false)).toThrow(/not on this computer/)
  })
  it('judges the host pg really uses: PG variables when the address has none', () => {
    env({ PGHOST: 'db.remote.invalid' })
    expect(() => dbTarget('postgres:///iec', false)).toThrow(/db\.remote\.invalid/)
    expect(() => dbTarget('postgres://u:s@/iec', false)).toThrow(/not on this computer/)
    env({ PGHOST: '127.0.0.1', PGPORT: '54330', PGDATABASE: 'viaenv' })
    expect(dbTarget('postgres://u:s@/', false)).toBe('127.0.0.1:54330/viaenv')
  })
  it('refuses a list of hosts when any is remote', () => {
    env()
    for (const url of ['postgres://u:s@localhost,db.remote.invalid/iec', 'postgres://u:s@/iec?host=localhost,db.remote.invalid'])
      expect(() => dbTarget(url, false), url).toThrow(/not on this computer|read cleanly/)
  })
  it('allows a remote host only with the flag, and still prints no password', () => {
    env()
    const url = 'postgres://u:topsecret@db.remote.invalid:5432/prod'
    expect(() => dbTarget(url, false)).toThrow(/not on this computer/)
    expect(dbTarget(url, true)).toBe('db.remote.invalid:5432/prod')
  })
  it('prints nothing of an address it cannot read cleanly (unencoded / # ? in a password)', () => {
    env()
    for (const url of [
      'postgres://u:12/34topsecret@db.remote.invalid/iec',
      'postgres://u:pa/ss-topsecret@db.remote.invalid/iec',
      'postgres://u:topsecret#x@db.remote.invalid/iec',
      'postgres://u:top?secret@db.remote.invalid/iec',
      'postgres://u:12@34topsecret/@db.remote.invalid/iec',
      'not a url with topsecret',
    ]) {
      for (const allow of [false, true]) {
        let msg = ''
        try {
          dbTarget(url, allow)
        } catch (e) {
          msg = (e as Error).message
        }
        expect(msg, `${url} allow=${allow}`).toMatch(/cannot be read cleanly/)
        expect(msg).not.toMatch(/topsecret|12|34|db\.remote|pa\/ss|\bu\b/)
      }
    }
  })
  it('refuses a missing address', () => {
    expect(() => dbTarget(undefined, true)).toThrow()
  })
})
