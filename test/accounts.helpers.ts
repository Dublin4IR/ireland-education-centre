import config from '@payload-config'
import { GRAPHQL_POST } from '@payloadcms/next/routes'
import { handleEndpoints, type Payload } from 'payload'
import { checkAnswer } from './openapi'

export const PASSWORD = 'not-a-real-password-1'
export const newEmail = () => `s-${crypto.randomUUID()}@test.invalid`
const anyAddress = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join('.')}`

// Fake for Next's `after`: work waits here until settle(), as it waits for the answer to go out in the app.
// Each test file wires it up with vi.mock('next/server'), which Vitest needs in the file itself.
export const waiting: (() => Promise<unknown>)[] = []
export const settle = async () => {
  while (waiting.length) await waiting.shift()!()
}

// Fake email provider: keeps messages instead of sending them.
type Mail = { to: string; subject: string; html: string }
export const fakeMail = (payload: Payload): Mail[] => {
  const sent: Mail[] = []
  ;(payload.email as { name: string }).name = 'fake' // `console` means: this site has no email service
  const sendEmail = async (m: unknown) => void sent.push(m as Mail)
  payload.email.sendEmail = sendEmail
  payload.sendEmail = sendEmail as Payload['sendEmail']
  return sent
}
export const tokenIn = (mail: Mail | undefined) => {
  const token = mail?.html.match(/token=([0-9a-f]+)/)?.[1]
  if (!token) throw new Error('no token in the email')
  return token
}

type Options = { cookie?: string; ip?: string; headers?: Record<string, string> }
const headers = ({ cookie, ip = anyAddress(), headers: more }: Options) => ({
  'content-type': 'application/json',
  'x-vercel-forwarded-for': ip,
  origin: 'http://localhost:3000',
  ...(cookie ? { cookie } : {}),
  ...more,
})

// The same entry point the app's catch-all API route uses.
export const api = async (method: string, path: string, body?: unknown, options: Options = {}) => {
  const res = await handleEndpoints({
    config,
    request: new Request(`http://localhost:3000/api${path}`, {
      method,
      headers: headers(options),
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }),
    }),
  })
  const bytes = Buffer.from(await res.arrayBuffer())
  const text = bytes.toString()
  const type = res.headers.get('content-type')?.split(';')[0]
  const json = type === 'application/pdf' ? null : JSON.parse(text)
  checkAnswer(method, path, res.status, json, type)
  return { status: res.status, headers: res.headers, bytes, text, json }
}

// The app has no GraphQL route; this proves the rules would hold if one were added.
export const graphql = async (query: string, options: Options = {}) => {
  const res = await GRAPHQL_POST(config)(
    new Request('http://localhost:3000/api/graphql', { method: 'POST', headers: headers(options), body: JSON.stringify({ query }) }),
  )
  return (await res.json()) as { data?: Record<string, unknown> | null; errors?: { message: string }[] }
}

export const signUpBody = (email: string, more: object = {}) => ({
  name: 'Test Student',
  email,
  dateOfBirth: '2000-01-31',
  password: PASSWORD,
  privacyNotice: true,
  ...more,
})

// A confirmed account made by server code.
export const newAccount = (payload: Payload, more: object = {}) =>
  payload.create({
    collection: 'accounts',
    disableVerificationEmail: true,
    data: {
      kind: 'student' as const,
      name: 'Test Student',
      email: newEmail(),
      password: PASSWORD,
      dateOfBirth: '2000-01-31T00:00:00.000Z',
      marketingConsent: false,
      _verified: true,
      ...more,
    },
  })

export const confirm = (token: string, password = PASSWORD) => api('POST', '/accounts/confirm', { token, password })

export const signIn = async (email: string, password = PASSWORD, collection = 'accounts') => {
  const { status, text, headers } = await api('POST', `/${collection}/login`, { email, password })
  const setCookie = headers.get('set-cookie') ?? ''
  return { status, text, setCookie, cookie: setCookie.split(';')[0] }
}

export const row = async (payload: Payload, email: string) =>
  (await payload.db.pool.query('SELECT * FROM accounts WHERE email = $1', [email])).rows[0] as Record<string, unknown> | undefined
