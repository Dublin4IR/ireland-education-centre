import { APIError, parseParams, type CollectionBeforeOperationHook } from 'payload'
import { isStaff } from '../access'

// Payload 3.96 checks a filter that crosses two links or more ("course.partner.x") in a promise nobody
// waits for, so when the field is private the request gets its 400 and the process also gets an unhandled
// rejection. Visitors could send those all day. No public page needs such a filter, so it is refused first.
const deepPath = (path: string) => path.split(/\.|__/).length > 2
// Every key at any level, so `and`, `or` and nested filters are covered; values are never read as paths.
const deepWhere = (where: unknown): boolean =>
  !!where && typeof where === 'object' && Object.entries(where).some(([key, value]) => deepPath(key) || deepWhere(value))
// A sort can be text, a list, or anything a visitor puts in the address: what is not text is refused too.
const deepSort = (sort: unknown) => [sort ?? []].flat().some((s) => typeof s !== 'string' || s.split(',').some(deepPath))
type Query = { where?: unknown; sort?: unknown } | false | null | undefined
const deep = (query: Query) => !!query && (deepWhere(query.where) || deepSort(query.sort))

export const shallowQueries: CollectionBeforeOperationHook = ({ args, overrideAccess, req }) => {
  if (overrideAccess || isStaff(req.user)) return
  const query = args as Query & { joins?: Record<string, Query> | false }
  // Each join field takes a filter and a sort of its own.
  if ([query, ...Object.values(query.joins || {})].some(deep)) throw new APIError('Filters can follow one link at most.', 400, undefined, true)
}

// How much one request from outside may ask of the database: 1,500 sort keys kept it busy for seconds, and a filter of 60,000
// words for more than half a minute (24 Dec 2026). Judged from the address by the route file, so Payload's own searches inside
// a request and the pages (src/site/data.ts) are never counted.
const MAX = { conditions: 20, characters: 200, values: 100, sortKeys: 5, rows: 100, depth: 2, page: 100_000 }
const LISTS = ['in', 'not_in', 'all'] // Payload splits their text at each comma

// Every condition (one field with one operator) as the list of its values. A value can hold a filter of its own ("contains").
const conditions = (where: unknown): unknown[][] =>
  Object.entries(where ?? {}).flatMap(([key, value]) =>
    /^(and|or)$/i.test(key)
      ? Object.values(value ?? {}).flatMap(conditions)
      : Object.entries(value ?? {}).flatMap(([operator, given]) => {
          const values: unknown[] = LISTS.includes(operator) && typeof given === 'string' ? given.split(',') : [given].flat()
          return [values, ...values.filter((v) => v && typeof v === 'object').flatMap(conditions)]
        }),
  )
const sortKeys = (sort: unknown) => [sort ?? []].flat().flatMap((s) => String(s).split(','))
const wholeTo = (most: number, value: unknown) => Number.isInteger(value) && (value as number) > 0 && (value as number) <= most

type Part = { where?: unknown; sort?: unknown; limit?: unknown; page?: unknown }
// What is too much in a query as it came in the address, or null.
export const tooMuch = (raw: Record<string, unknown>): string | null => {
  try {
    const query = parseParams({ ...raw })
    const joins = Object.values(query.joins || {}) as (Part | false)[]
    const parts = [query as Part, ...joins.filter((join) => join !== false)]
    const asked = parts.flatMap(({ where }) => conditions(where))
    if (asked.length > MAX.conditions) return `A request can have ${MAX.conditions} filters at most.`
    if (asked.some((values) => values.length > MAX.values)) return `A filter can list ${MAX.values} values at most.`
    if (asked.flat().some((value) => String(value).length > MAX.characters)) return `A filter value can have ${MAX.characters} characters at most.`
    if (parts.some(({ sort }) => sortKeys(sort).length > MAX.sortKeys)) return `A list can be sorted by ${MAX.sortKeys} fields at most.`
    // Without pages and without a limit Payload sends every row. What is not a whole number is refused too.
    const everyRow = query.limit === undefined && query.pagination === false
    if (everyRow || parts.some(({ limit }) => limit !== undefined && !wholeTo(MAX.rows, limit))) return `\`limit\` can be 1 to ${MAX.rows}.`
    // Too far a page, or none at all, is an error in the database.
    if (parts.some(({ page }) => page !== undefined && !wholeTo(MAX.page, page))) return `\`page\` can be 1 to ${MAX.page}.`
    // Payload would give it back as if it were the stored row.
    if (query.data !== undefined) return '`data` cannot be in the address.'
    // Whole numbers only: Payload reads 9e-7 as 9.
    if (query.depth !== undefined && !(Number.isInteger(query.depth) && (query.depth as number) <= MAX.depth)) return `\`depth\` can be ${MAX.depth} at most.`
    return null
  } catch {
    return 'The query cannot be read.'
  }
}
