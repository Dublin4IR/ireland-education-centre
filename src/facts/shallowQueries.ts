import { APIError, type CollectionBeforeOperationHook } from 'payload'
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
