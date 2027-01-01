import config from '@payload-config'
import { REST_DELETE, REST_GET, REST_OPTIONS, REST_PATCH, REST_POST, REST_PUT } from '@payloadcms/next/routes'
import { createPayloadRequest } from 'payload'
import { isStaff } from '../../../../access'
import { tooMuch } from '../../../../facts/shallowQueries'

// Payload answers a POST with one of these as a GET, with the body as its query. Only the fields of /admin need that.
const POSING = ['x-http-method-override', 'x-payload-http-method-override']
// Payload's reader of filters stops here, empty ones counted, while its settings pages read `depth` from the whole address.
const PARAMETERS = 1000

// Here and not in a hook: this sees the request itself, before Payload reads its body, and never Payload's own inner searches.
const refusal = async (request: Request) => {
  const posing = request.method === 'POST' && POSING.some((name) => request.headers.has(name))
  if (!posing && !request.url.includes('?')) return null
  // Payload's own reading of the address. Without the cookies, so a visitor costs the database nothing.
  const { payload, query } = await createPayloadRequest({ config, request: new Request(request.url) })
  const message = posing
    ? 'This address takes no method override.'
    : request.url.split('&').length > PARAMETERS
      ? 'An address can have 1,000 parameters at most.'
      : tooMuch(query)
  if (!message || isStaff((await payload.auth({ headers: request.headers })).user)) return null
  return Response.json({ errors: [{ message }] }, { status: 400 })
}

// "Edit many" shows the message alone and leaves out why a row was refused. It is the only one of Payload's lists that sends a form;
// "Publish", "Unpublish" and "Delete" send JSON and show the reasons below the message by themselves.
const withReasons = async (request: Request, response: Response) => {
  if (request.method !== 'PATCH' || response.status !== 400 || !request.headers.get('content-type')?.startsWith('multipart/form-data')) return response
  const body = await response.clone().json()
  if (!Array.isArray(body.docs) || !body.errors?.length) return response
  const reasons = [...new Set(body.errors.map((error: { message: string }) => error.message))]
  return Response.json({ ...body, message: [body.message, ...reasons.slice(0, 3)].join(' ') }, { headers: response.headers, status: response.status })
}

type Handler = ReturnType<typeof REST_GET>
const guarded = (handler: Handler): Handler => async (request, args) => {
  const refused = await refusal(request)
  if (refused) return refused
  const response = await withReasons(request, await handler(request, args))
  // An image sets its cache header before it is known to open (src/collections/Media.ts). No error is ever kept.
  if (response.status >= 400 && response.headers.get('cache-control')?.includes('public')) response.headers.delete('cache-control')
  return response
}

export const GET = guarded(REST_GET(config))
export const POST = guarded(REST_POST(config))
export const DELETE = guarded(REST_DELETE(config))
export const PATCH = guarded(REST_PATCH(config))
export const PUT = guarded(REST_PUT(config))
export const OPTIONS = REST_OPTIONS(config)
