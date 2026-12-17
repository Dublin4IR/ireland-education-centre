// Small pure rules for the public site: what a visitor may send, and how stored facts are shown.

export const LEVELS = ['bachelor', 'master', 'diploma', 'short'] as const
export type Level = (typeof LEVELS)[number]

export const isSlug = (s: unknown): s is string => typeof s === 'string' && s.length <= 100 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s)
export const isUuid = (s: unknown): s is string => typeof s === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(s)

// Only https goes out as a link, whatever was stored (a draft skips the editor's own check).
export const safeHref = (url: string | null | undefined): string | undefined => {
  if (!url || !/^https:\/\/[^\s\\]+$/.test(url) || !URL.canParse(url)) return undefined
  return url
}

// D-112: a fact past its review date says so. Compared when the page is made, never stored.
export const isOverdue = (reviewDue: string | null | undefined, now = new Date()): boolean => {
  if (!reviewDue) return false
  const due = new Date(reviewDue)
  return !Number.isNaN(due.getTime()) && due < now
}

export type Params = Record<string, string | string[] | undefined>
// A value counts only when it is one plain string. A list (?level=a&level=b), a NUL byte or a long text is "bad".
const one = (params: Params, key: string): string | undefined | null => {
  const v = params[key]
  if (v === undefined || v === '') return undefined
  return typeof v === 'string' && v.length <= 100 && !v.includes('\0') ? v : null
}

export type CourseFilter = { partner?: string; campus?: string; level?: Level; page: number; bad: boolean }
// Odd values never reach the database: a bad filter gives an empty list, a bad page number gives page 1.
export const parseCourseFilter = (params: Params): CourseFilter => {
  const partner = one(params, 'partner')
  const campus = one(params, 'campus')
  const level = one(params, 'level')
  const page = one(params, 'page')
  const bad =
    partner === null || campus === null || level === null ||
    (partner !== undefined && !isSlug(partner)) ||
    (campus !== undefined && !isUuid(campus)) ||
    (level !== undefined && !(LEVELS as readonly string[]).includes(level))
  const n = page && /^[0-9]{1,4}$/.test(page) ? Number(page) : 1
  return {
    ...(partner && isSlug(partner) ? { partner } : {}),
    ...(campus && isUuid(campus) ? { campus } : {}),
    ...(level && (LEVELS as readonly string[]).includes(level) ? { level: level as Level } : {}),
    page: n >= 1 ? n : 1,
    bad,
  }
}

export const MAX_QUERY = 100
export const cleanQuery = (q: unknown): string | null => {
  if (typeof q !== 'string') return null
  const t = q.replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim()
  return t && t.length <= MAX_QUERY ? t : null
}

// The page a counted link says it was clicked on. The visitor chooses this text, so it is stored only if it is one of
// our fixed pages or the link's own course or partner page (`own`, worked out from the link). Anything else is stored
// as "no page": invented addresses would fill the table and could carry personal data (a name in a made-up path).
const FIXED = new Set(['/', '/courses', '/universities', '/essentials', '/scholarships', '/guide', '/visa', '/search', '/calculator', '/pillars/1', '/pillars/2', '/pillars/3', '/pillars/4', '/pillars/5'])
export const clickPage = (from: unknown, own: string[] = []): string => (typeof from === 'string' && (FIXED.has(from) || own.includes(from)) ? from : '')

export const money = (cents: number) => new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }).format(cents / 100)
export const day = (iso: string | null | undefined) => (iso ? new Date(iso).toISOString().slice(0, 10) : '')
