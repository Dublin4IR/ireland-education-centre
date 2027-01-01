import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { MAX_BYTES } from '../src/documents/limits'
import { verdict } from '../src/documents/jobs'
import { keyOf, readSettings } from '../src/documents/storage'
import { StudentDocuments } from '../src/collections/StudentDocuments'

// The pure parts of student documents: no database, no network, no browser.

const PDF = Buffer.from('%PDF-')
describe('the scan verdict', () => {
  const cases: [string | undefined, Parameters<typeof verdict>[1], ReturnType<typeof verdict>][] = [
    [undefined, undefined, null], // GuardDuty has not answered yet
    ['', undefined, null],
    ['THREATS_FOUND', undefined, 'infected'],
    ['UNSUPPORTED', undefined, 'rejected'], // a PDF with a password
    ['ACCESS_DENIED', undefined, 'rejected'],
    ['FAILED', undefined, 'rejected'],
    ['no_threats_found', undefined, 'rejected'], // only the exact tag passes
    ['NO_THREATS_FOUND', undefined, 'rejected'], // passed, but the file was not read
    ['NO_THREATS_FOUND', { start: PDF, size: 100, declared: 100 }, 'clean'],
    ['NO_THREATS_FOUND', { start: PDF, size: MAX_BYTES, declared: MAX_BYTES }, 'clean'],
    ['NO_THREATS_FOUND', { start: PDF, size: MAX_BYTES + 1, declared: MAX_BYTES + 1 }, 'rejected'],
    ['NO_THREATS_FOUND', { start: PDF, size: 101, declared: 100 }, 'rejected'], // not the size the link was asked for
    ['NO_THREATS_FOUND', { start: Buffer.from('MZ\x90\x00\x03'), size: 100, declared: 100 }, 'rejected'], // a program renamed .pdf
    ['NO_THREATS_FOUND', { start: Buffer.from('<html'), size: 100, declared: 100 }, 'rejected'],
    ['NO_THREATS_FOUND', { start: Buffer.from(' %PDF'), size: 100, declared: 100 }, 'rejected'],
    ['NO_THREATS_FOUND', { start: Buffer.from('%PDF'), size: 4, declared: 4 }, 'rejected'],
    ['NO_THREATS_FOUND', { start: PDF, size: NaN, declared: NaN }, 'rejected'],
  ]
  for (const [tag, file, want] of cases) it(`${tag} ${file ? `${file.start.toString('latin1')} ${file.size}/${file.declared}` : ''}: ${want}`, () => expect(verdict(tag, file)).toBe(want))
})

describe('the storage settings', () => {
  const ALL = { DOCS_S3_BUCKET: 'b', DOCS_S3_REGION: 'eu-west-1', DOCS_S3_ACCESS_KEY_ID: 'k', DOCS_S3_SECRET_ACCESS_KEY: 's' }
  it('all four, or off', () => {
    expect(readSettings({})).toBeNull()
    for (const key of Object.keys(ALL)) expect(readSettings({ ...ALL, [key]: '' }), key).toBeNull()
    expect(readSettings(ALL)).toMatchObject({ bucket: 'b', config: { region: 'eu-west-1', credentials: { accessKeyId: 'k', secretAccessKey: 's' }, requestChecksumCalculation: 'WHEN_REQUIRED', maxAttempts: 2, requestHandler: { connectionTimeout: 3_000, requestTimeout: 10_000, throwOnRequestTimeout: true } } })
    expect(readSettings(ALL)!.config).not.toHaveProperty('endpoint')
  })
  it('an endpoint other than this machine is refused, so papers cannot be sent to a store someone typed', () => {
    for (const endpoint of ['https://s3.example.invalid', 'http://169.254.169.254', 'http://127.0.0.1.example.invalid:9000', 'not a url', 'http://10.0.0.1:9000']) expect(readSettings({ ...ALL, DOCS_S3_ENDPOINT: endpoint }), endpoint).toBeNull()
    for (const endpoint of ['http://127.0.0.1:9000', 'http://localhost:9000', 'http://[::1]:9000']) expect(readSettings({ ...ALL, DOCS_S3_ENDPOINT: endpoint })?.config, endpoint).toMatchObject({ endpoint, forcePathStyle: true })
  })
})

it('the storage key is the folder, the random folder of the row, and the name', () => {
  expect(keyOf({ prefix: 'docs', _objectkey: 'a1', filename: 'b.pdf' })).toBe('docs/a1/b.pdf')
  expect(keyOf({ prefix: 'docs', _objectkey: null, filename: 'b.pdf' })).toBe('docs/b.pdf')
})

// The Admin's log screen skips Payload's access rules and asks for itself.
vi.mock('@payloadcms/next/templates', () => ({ DefaultTemplate: ({ children }: { children: unknown }) => children }))
vi.mock('@payloadcms/ui', () => ({ Gutter: ({ children }: { children: unknown }) => children }))
const readLog = vi.fn(async () => [{ at: '2026-12-18T10:00:00Z', action: 'view', student_name: 'Sam', student_email: 'sam@test.invalid', staff_name: 'Ann', by_student: false, original_name: '<b>CV</b>.pdf', doc_type: 'cv' }])
vi.mock('../src/documents/log', async (original) => ({
  ...(await original<object>()),
  readLog,
  logChoices: async () => [{ id: '00000000-0000-4000-8000-000000000001', name: 'Ann', email: 'ann@test.invalid' }],
  studentByEmail: async (_: unknown, email: string) => (email === 'sam@test.invalid' ? 'a1' : undefined),
}))
it("Payload's admin never fetches a file for a preview: that would log a view nobody made", () => {
  expect(StudentDocuments.upload).toMatchObject({ displayPreview: false, pasteURL: false, crop: false, focalPoint: false })
})

describe('the document access log screen', () => {
  const render = async (user: object | null, searchParams: Record<string, string> = {}) => {
    const { DocumentLogView } = await import('../src/components/DocumentLogView')
    const props = { initPageResult: { req: { user, payload: {}, i18n: {} }, permissions: {}, locale: undefined, visibleEntities: {} }, params: {}, searchParams }
    return renderToStaticMarkup((await DocumentLogView(props as never)) as import('react').ReactNode)
  }
  it('a visitor: is sent to the sign-in page with the page asked for, and the log is not read', async () => {
    readLog.mockClear()
    await expect(render(null, { from: '2026-12-01' })).rejects.toMatchObject({ digest: 'NEXT_REDIRECT;replace;/admin/login?redirect=%2Fadmin%2Fdocument-log%3Ffrom%3D2026-12-01;307;' })
    expect(readLog).not.toHaveBeenCalled()
  })
  const people: [string, object | null, boolean][] = [
    ['a student', { collection: 'accounts', kind: 'student', _strategy: 'local-jwt' }, false],
    ['a company', { collection: 'accounts', kind: 'company', _strategy: 'local-jwt' }, false],
    ...['adviser', 'editor', 'sales', 'builder', 'teacher', 'fineanswer'].map((role): [string, object, boolean] => [`${role} with 2-step`, { collection: 'users', role, _strategy: 'totp' }, false]),
    ['admin without 2-step', { collection: 'users', role: 'admin', _strategy: 'local-jwt' }, false],
    ['a deactivated admin', { collection: 'users', role: 'admin', deactivatedAt: '2026-01-01T00:00:00Z', _strategy: 'totp' }, false],
    ['admin with 2-step', { collection: 'users', role: 'admin', _strategy: 'totp' }, true],
  ]
  for (const [name, user, sees] of people) {
    it(`${name}: ${sees ? 'sees the log' : 'is told no, and the log is not read'}`, async () => {
      readLog.mockClear()
      const html = await render(user)
      expect(html.includes('Ann') && html.includes('sam@test.invalid'), html).toBe(sees)
      expect(html.includes('You do not have access to this page.')).toBe(!sees)
      expect(readLog).toHaveBeenCalledTimes(sees ? 1 : 0)
    })
  }
  it('a line kept after its file was deleted says who, whose, what, when, and that the file was deleted', async () => {
    readLog.mockResolvedValueOnce([{ at: '2026-12-18T10:00:00Z', action: 'view', student_name: 'Sam', student_email: 'sam@test.invalid', staff_name: 'Ann', by_student: false, original_name: null, doc_type: null }] as never)
    const html = await render({ collection: 'users', role: 'admin', _strategy: 'totp' })
    expect(html).toMatch(/<td>18 Dec 2026[^<]*<\/td><td>Opened<\/td><td>Ann<\/td><td>Sam \(sam@test\.invalid\)<\/td><td>The file was deleted<\/td>/)
  })
  it('filters go through as given, a name is text, and an unknown email shows nothing', async () => {
    const admin = { collection: 'users', role: 'admin', _strategy: 'totp' }
    readLog.mockClear()
    const html = await render(admin, { studentEmail: 'sam@test.invalid', staff: '00000000-0000-4000-8000-000000000001', from: '2026-12-01', to: '2026-12-18' })
    expect(readLog).toHaveBeenCalledWith({}, { student: 'a1', staff: '00000000-0000-4000-8000-000000000001', from: '2026-12-01', to: '2026-12-18' })
    expect(html).toContain('&lt;b&gt;CV&lt;/b&gt;.pdf')
    expect(html).toContain('<option value="00000000-0000-4000-8000-000000000001" selected="">Ann (ann@test.invalid)</option>') // two staff can share a name
    expect(html).toMatch(/<label for="studentEmail">.*<label for="staff">.*<label for="from">.*<label for="to">/s)
    readLog.mockClear()
    expect(await render(admin, { studentEmail: 'nobody@test.invalid' })).toContain('No student account has this email address.')
    expect(readLog).not.toHaveBeenCalled()
    for (const bad of [{ staff: "x' OR '1'='1" }, { from: 'yesterday' }, { to: '18/12/2026' }] as Record<string, string>[]) {
      const page = await render(admin, bad)
      expect(page, JSON.stringify(bad)).toContain('Invalid filter')
      expect(page).not.toContain('sam@test.invalid')
    }
    expect(readLog).not.toHaveBeenCalled()
  })
})
