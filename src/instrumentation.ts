import type { Instrumentation } from 'next'
import { report } from './errorReport'

// Next calls this when a page, a route or the proxy fails. Payload answers its own errors, so those of /api and of the jobs
// never come here: src/logger.ts reports them. The page's pattern goes along, never the address or the headers.
export const onRequestError: Instrumentation.onRequestError = async (error, _request, { routeType, routePath }) => {
  await report(error, { where: `${routeType} ${routePath}`, digest: (error as { digest?: unknown } | null)?.digest })?.()
}
