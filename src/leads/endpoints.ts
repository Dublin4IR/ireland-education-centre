import { sql } from '@payloadcms/db-postgres'
import { createHash } from 'node:crypto'
import { APIError, commitTransaction, Forbidden, initTransaction, killTransaction, ValidationError, type Endpoint, type PayloadRequest } from 'payload'
import { totpAccess } from 'payload-totp'
import { accountId, hasRole } from '../access'
import { tooMany } from '../accounts/endpoints'
import { membershipsOf, roleIn } from '../companies/data'
import { lockCompany } from '../companies/endpoints'
import { requireTx } from '../db/tables'
import { later } from '../later'
import { overLimit } from '../db/formRate'
import { newsToken } from '../email/kinds'
import { mail } from '../email/mail'
import { deleteLeadsOf, leadCounts, leadsOf, logPrivacy } from './data'
import { checkQuote, checkSignup, cleanReference, COUNT_ROLES, emailError, PILLARS, referenceError, TOKEN, type QuoteInput } from './rules'
import { cleanEmail } from '../accounts/rules'

// The public lead forms (T1-11, T1-12, T1-13). Payload's own create is closed (G12), so these are the only way in.
// Each takes JSON, or a plain HTML form post (so a page works without JavaScript), and answers a form post with a
// redirect back to its page. Everything public reads from `body`, never from the URL.

type Body = Record<string, unknown>
const MAX_BODY = 20_000 // characters: far above the longest honest form

const readBody = async (req: PayloadRequest): Promise<{ body: Body; form: boolean }> => {
  const type = req.headers.get('content-type')?.split(';')[0].trim()
  if (type !== 'application/json' && type !== 'application/x-www-form-urlencoded') throw new APIError('Send JSON.', 415)
  const text = (await req.text?.()) ?? ''
  if (text.length > MAX_BODY) throw new APIError('Too long.', 400)
  const form = type === 'application/x-www-form-urlencoded'
  let body: unknown
  try {
    body = form ? Object.fromEntries(new URLSearchParams(text)) : JSON.parse(text)
  } catch {
    body = null
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new APIError('Invalid JSON.', 400)
  if (form) for (const tick of ['isAdult', 'marketingConsent']) if ((body as Body)[tick] === 'on') (body as Body)[tick] = true // an HTML checkbox
  return { body: body as Body, form }
}

// A path, not a full address: the policy in src/proxy.ts (form-action 'self') stops a form whose answer leads to another
// address, and the site also runs at addresses other than SITE_URL (Vercel previews).
const back = (path: string, query = '') => new Response(null, { status: 303, headers: { Location: `${path}${query}` } })
const wrong = (fields: string[]) => `?${fields.map((f) => `error=${f}`).join('&')}`

const invalid = (collection: string, errors: Record<string, string>): never => {
  throw new ValidationError({ collection, errors: Object.entries(errors).map(([path, message]) => ({ path, message })) })
}

// ---- Quote request ----

const topicList = async (req: PayloadRequest): Promise<string[]> => {
  const { trainingTopics } = await req.payload.findGlobal({ slug: 'site-settings', select: { trainingTopics: true }, overrideAccess: false })
  return (trainingTopics ?? []).map((t) => t.label)
}

// Of a signed-in admin of exactly one company the quote belongs to it, and this answers with its name. Only the login counts,
// never what was typed: a stranger could put a quote on a company's page. The company is locked and the role asked again
// after that, so a role taken away at this moment counts.
const saveQuote = async (req: PayloadRequest, quote: QuoteInput): Promise<string | null> => {
  const save = (company?: string) =>
    req.payload.create({ collection: 'quote-requests', data: { ...quote, status: 'new', pillar: '4', company }, depth: 0, overrideAccess: true, req })
  const me = accountId(req.user)
  const [only, ...more] = me ? await membershipsOf(req.payload.db.drizzle, String(me)) : []
  if (!only || more.length || only.role !== 'company_admin') {
    await save()
    return null
  }
  await initTransaction(req)
  try {
    const tx = await requireTx(req)
    await lockCompany(tx, only.company)
    const still = (await roleIn(tx, only.company, String(me))) === 'company_admin'
    await save(still ? only.company : undefined)
    await commitTransaction(req)
    return still ? only.name : null
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

export const requestQuote: Endpoint = {
  path: '/submit',
  method: 'post',
  handler: async (req) => {
    const { payload } = req
    const { body, form } = await readBody(req)
    if (await overLimit(req, 'quote', { max: 5 })) return form ? back('/corporate/quote', wrong(['limit'])) : tooMany()
    const checked = checkQuote(body, await topicList(req))
    if (!checked.ok) return form ? back('/corporate/quote', wrong(Object.keys(checked.errors))) : invalid('quote-requests', checked.errors)
    // `website` is the trap: hidden on the page, so only a bot fills it, and it is told all went well.
    let company: string | null = null
    if (!body.website) {
      company = await saveQuote(req, checked.data)
      // After the answer, and with no name or message in it (D-097). A missing address must not fail the form.
      later(payload, async () => {
        if (!process.env.SALES_ALERT_EMAIL) return payload.logger.warn('quote alert: SALES_ALERT_EMAIL is not set, so Sales was not told (see .env.example)')
        // 3 an hour, whoever sends: they all say the same, and the list shows every quote.
        if (!(await overLimit(req, 'quote-alert', { max: 3, who: 'sales' }))) await mail(payload, 'quoteAlert', {})
      })
    }
    return form ? back('/corporate/quote', '?done=1') : Response.json({ message: `We got your request. ${company ? `You find it on the page of ${company}. ` : ''}Someone will be in touch.` })
  },
}

// ---- Notify-me ----

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex')
const DONE = { message: 'If everything is right, an email is on its way. Please check your inbox.' }

const subscribe: Endpoint = {
  path: '/subscribe',
  method: 'post',
  handler: async (req) => {
    const { payload } = req
    const { body, form } = await readBody(req)
    const asked = typeof body.pillar === 'string' || typeof body.pillar === 'number' ? String(body.pillar) : ''
    const page = PILLARS.includes(asked as never) && `/notify/${asked}` // anything else answers as JSON
    const html = form && page
    if (await overLimit(req, 'notify', { max: 10 })) return html ? back(page, wrong(['limit'])) : tooMany()
    const checked = checkSignup(body)
    if (!checked.ok) return html ? back(page, wrong(Object.keys(checked.errors))) : invalid('signups', checked.errors)
    const { email, pillar, marketingConsent } = checked.data
    if (await overLimit(req, 'emails', { max: 10 })) return html ? back(page, wrong(['limit'])) : tooMany()
    // The same answer whatever is in the table, and the work comes after it, so neither the words nor the time say
    // whether the address is already listed.
    if (!body.website) {
      later(payload, async () => {
        // Per address, so nobody can fill a stranger's inbox. Silent: the answer above is already given.
        if (await overLimit(req, 'notify-email', { max: 3, who: email })) return
        const at = new Date() // the link is made from it, so that a later try can make the same one again
        // A confirmed row is left alone, so a stranger cannot cancel its unsubscribe link or change its consent.
        // An unconfirmed one belongs to whoever asked last, as with sign-up: nobody has proved the address yet.
        const { rows } = await payload.db.drizzle.execute<{ id: string }>(sql`
          INSERT INTO signups (email, pillar, is_adult, marketing_consent, unsubscribe_token_hash, created_at)
          VALUES (${email}, ${pillar}, true, ${marketingConsent}, ${hashToken(newsToken(payload, email, pillar, at))}, ${at.toISOString()})
          ON CONFLICT (email, pillar) DO UPDATE SET marketing_consent = EXCLUDED.marketing_consent,
            unsubscribe_token_hash = EXCLUDED.unsubscribe_token_hash, updated_at = now(),
            created_at = EXCLUDED.created_at -- a new try restarts the clock, or the leads job would delete a fresh sign-up the next night
          WHERE signups.confirmed_at IS NULL
          RETURNING id`)
        // The email says plainly that confirming also agrees to marketing when the box was ticked: the person who
        // ticked it may not be the owner of the address.
        if (rows[0]) await mail(payload, 'confirmSignup', { id: rows[0].id })
      })
    }
    return html ? back(`/notify/${pillar}`, '?done=1') : Response.json(DONE)
  },
}

// Both links are pages with a button (src/leads/emails.ts); the button posts the token here. One secret serves both.
const withToken = (path: '/confirm' | '/unsubscribe', run: (req: PayloadRequest, hash: string) => Promise<{ rows: unknown[] }>, message: string): Endpoint => ({
  path,
  method: 'post',
  handler: async (req) => {
    const { body, form } = await readBody(req)
    const token = typeof body.token === 'string' ? body.token : ''
    const done = TOKEN.test(token) && (await run(req, hashToken(token))).rows.length > 0
    if (done) return form ? back(`/notify${path}`, '?done=1') : Response.json({ message })
    if (form) return back(`/notify${path}`, '?error=1')
    throw new APIError('This link does not work any more.', 400)
  },
})

export const signupEndpoints: Endpoint[] = [
  subscribe,
  // Confirming twice is harmless, so a second click on the same link still says it worked.
  withToken(
    '/confirm',
    ({ payload }, hash) =>
      payload.db.drizzle.execute(sql`UPDATE signups SET confirmed_at = coalesce(confirmed_at, now()), updated_at = now() WHERE unsubscribe_token_hash = ${hash} RETURNING id`),
    'Your email address is confirmed.',
  ),
  withToken(
    '/unsubscribe',
    ({ payload }, hash) => payload.db.drizzle.execute(sql`DELETE FROM signups WHERE unsubscribe_token_hash = ${hash} RETURNING id`),
    'You are off the list and your email address is deleted.',
  ),
]

// ---- Staff ----

// Custom endpoints skip the access rules, so each asks for itself, with 2-step passed (doc 07 G13).
const counter = totpAccess(({ req }) => hasRole(req.user as never, ...COUNT_ROLES))
export const adminOnlyTotp = totpAccess(({ req }) => hasRole(req.user as never, 'admin'))
export const allowed = async (check: typeof counter, req: PayloadRequest) => !!req.user && (await check({ req })) === true

export const countsEndpoint: Endpoint = {
  path: '/leads/counts',
  method: 'get',
  handler: async (req) => {
    if (!(await allowed(counter, req))) throw new Forbidden(req.t)
    return Response.json(await leadCounts(req.payload))
  },
}

// For the endpoints that show or delete a person's data: no answer is kept by a browser or a server on the way, errors too.
export const noStore = (endpoint: Endpoint): Endpoint => ({
  ...endpoint,
  handler: async (req) => {
    try {
      const res = await endpoint.handler(req)
      res.headers.set('Cache-Control', 'no-store')
      return res
    } catch (error) {
      ;(req.responseHeaders ??= new Headers()).set('Cache-Control', 'no-store') // Payload puts these on its error answer
      throw error
    }
  },
})

const ACTIONS = ['find', 'delete'] as const

// A person with no account who only sent a quote or signed up (T1-22, doc 07 7.1). The Admin ticks that the request
// came from that very address; without the tick nothing is shown or deleted. Body is read first so a bad body is
// always 400 or 415, whoever sends it. The export, accounts and what stays of them: src/leads/person.ts.
export const privacyEndpoint = noStore({
  path: '/leads/privacy',
  method: 'post',
  handler: async (req) => {
    const { body } = await readBody(req)
    if (!(await allowed(adminOnlyTotp, req))) throw new Forbidden(req.t)
    const action = ACTIONS.find((a) => a === body.action)
    const errors: Record<string, string> = {}
    if (emailError(body.email)) errors.email = 'Enter a valid email address.'
    if (!action) errors.action = 'Choose find or delete.'
    if (body.requestCameFromThisAddress !== true) errors.requestCameFromThisAddress = 'Confirm that the request came from this address.'
    const wrongReference = action === 'delete' && referenceError(body.reference)
    if (wrongReference) errors.reference = wrongReference
    if (Object.keys(errors).length) invalid('quote-requests', errors)
    const email = cleanEmail(body.email)
    const { payload } = req
    payload.logger.info({ msg: 'leads privacy tool used', action, by: req.user!.id }) // never the address
    if (action === 'delete') {
      const deleted = await payload.db.drizzle.transaction(async (tx) => {
        const counts = await deleteLeadsOf(tx, email)
        const account = sql`(SELECT id FROM accounts WHERE email = ${email})` // it stays: `counts` says that only these rows went
        await tx.execute(logPrivacy({ by: req.user!.id as string, reference: cleanReference(body.reference), account, action, counts }))
        return counts
      })
      return Response.json({ deleted })
    }
    const found = await leadsOf(payload.db.drizzle, email)
    return Response.json({
      quoteRequests: found.quoteRequests.map(({ id, createdAt, status }) => ({ id, createdAt, status })),
      signups: found.signups.map(({ id, pillar, createdAt, confirmedAt }) => ({ id, pillar, createdAt, confirmed: confirmedAt !== null })),
    })
  },
})
