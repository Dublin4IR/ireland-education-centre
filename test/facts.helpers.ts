import config from '@payload-config'
import { GRAPHQL_POST, REST_GET, REST_PATCH, REST_POST, REST_DELETE } from '@payloadcms/next/routes'
import type { CollectionSlug, Payload } from 'payload'
import { payloadInstance, staff } from './helpers'

export const FACTS = ['partners', 'campuses', 'courses', 'offerings', 'scholarships', 'cost-figures', 'essentials', 'guide-pages', 'visa-steps'] as const
export const uid = () => crypto.randomUUID()
export const admin = () => staff(uid(), 'admin')
export const editor = () => staff(uid(), 'editor')
export const account = (kind: 'student' | 'company') => ({ id: uid(), collection: 'accounts', kind })

const SOURCE = { sourceUrl: 'https://source.test.invalid/fact', checkedOn: '2026-12-01T12:00:00.000Z' }
export const DUE = '2027-06-01T12:00:00.000Z' // SOURCE.checkedOn plus 6 months

type Data = Record<string, unknown>
// Rich text as the editor saves it: one paragraph, then any extra nodes.
export const rich = (...extra: Data[]) => ({
  root: {
    type: 'root', format: '', indent: 0, version: 1, direction: null,
    children: [{ type: 'paragraph', format: '', indent: 0, version: 1, direction: null, children: [textNode('Text'), ...extra] }],
  },
})
const textNode = (text: string) => ({ type: 'text', text, detail: 0, format: 0, mode: 'normal', style: '', version: 1 })
export const link = (fields: Data, type = 'link') => ({
  type, id: uid(), format: '', indent: 0, version: 3, direction: null, fields: { newTab: false, ...fields }, children: [textNode('link')],
})
// Test rows are built from loose objects, so the generated types are stepped around in this one place.
export type Doc = Data & { id: string; _status?: string; reviewDue?: string | null }
type Opts = { user?: unknown; draft?: boolean; overrideAccess?: boolean; id?: string; where?: unknown; file?: unknown }
export const op = (payload: Payload, name: 'create' | 'update' | 'delete', collection: string, data: Data, opts: Opts = {}) =>
  (payload[name] as unknown as (a: unknown) => Promise<Doc>)({ collection: collection as CollectionSlug, data, depth: 0, ...opts })

// A publishable row of every content collection, with the rows it needs.
export const makeRow = async (payload: Payload, slug: string): Promise<Data> => {
  const key = uid()
  const published = (s: string, d: Data) => op(payload, 'create', s, { ...d, _status: 'published' }).then((r) => r.id)
  const partner = async () => published('partners', await makeRow(payload, 'partners'))
  const own: Record<string, () => Promise<Data>> = {
    partners: async () => ({ name: `P ${key}`, slug: `p-${key}`, website: 'https://p.test.invalid', agreementNote: 'SECRET-NOTE', logoPermissionOn: '2026-01-05T12:00:00.000Z' }),
    campuses: async () => ({ partner: await partner(), name: 'Main' }),
    courses: async () => ({ partner: await partner(), title: 'MSc Data', slug: 'msc-data', level: 'master', officialUrl: 'https://p.test.invalid/c', visaStatus: 'adviser_checks' }),
    offerings: async () => {
      const p = await partner()
      return {
        course: await published('courses', { ...(await makeRow(payload, 'courses')), partner: p }),
        campus: await published('campuses', { ...(await makeRow(payload, 'campuses')), partner: p }),
        intakeMonth: 9,
        intakeYear: 2027,
        feeNonEuCents: 1250000,
      }
    },
    scholarships: async () => ({ title: 'S', giver: 'partner', partner: await partner() }),
    'cost-figures': async () => ({ area: 'dublin', category: 'rent', accommodationType: 'shared_room', amountCents: 90000, period: 'month' }),
    essentials: async () => ({ category: 'bank', provider: 'B', shortLink: (await op(payload, 'create', 'short-links', { slug: `e-${key}`, targetUrl: 'https://e.test.invalid' })).id }),
    'guide-pages': async () => ({ title: 'G', slug: `g-${key}`, body: rich() }),
    'visa-steps': async () => {
      const { docs } = await payload.find({ collection: 'visa-steps', sort: '-stepOrder', limit: 1, overrideAccess: true })
      return { stepOrder: (docs[0]?.stepOrder ?? 0) + 1, title: 'V', text: rich() }
    },
    pages: async () => ({ title: 'Privacy', slug: `l-${key}`, body: rich(), lastUpdated: SOURCE.checkedOn }),
  }
  return { ...(await own[slug]()), ...(slug === 'pages' ? {} : SOURCE) }
}
export const publish = async (payload: Payload, slug: string, extra: Data = {}) =>
  op(payload, 'create', slug, { ...(await makeRow(payload, slug)), _status: 'published', ...extra })

// The real route handlers, as an anonymous visitor.
const HANDLERS = { GET: REST_GET, POST: REST_POST, PATCH: REST_PATCH, DELETE: REST_DELETE }
// The 2-step strategy asks Next for cookies, which do not exist outside a running server. Payload logs that
// on every call and carries on as anonymous, so its log is off here: every caller checks the answer itself.
const quiet = async () => {
  ;(await payloadInstance()).logger.level = 'silent'
}
export const rest = async (method: keyof typeof HANDLERS, path: string, body?: unknown) => {
  await quiet()
  const res = await HANDLERS[method](config)(
    new Request(`http://localhost/api/${path}`, {
      method,
      ...(body instanceof FormData ? { body } : body ? { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } } : {}),
    }),
    { params: Promise.resolve({ slug: path.split('?')[0].split('/') }) },
  )
  const text = await res.text()
  return { status: res.status, text, json: () => JSON.parse(text) }
}
export const graphql = async (query: string) => {
  await quiet()
  const res = await GRAPHQL_POST(config)(
    new Request('http://localhost/api/graphql', { method: 'POST', body: JSON.stringify({ query }), headers: { 'content-type': 'application/json' } }),
  )
  return res.text()
}
