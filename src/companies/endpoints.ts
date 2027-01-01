import { sql } from '@payloadcms/db-postgres'
import { APIError, createLocalReq, Forbidden, generateExpiredPayloadCookie, generatePayloadCookie, loginOperation, UnauthorizedError, ValidationError, type PayloadRequest } from 'payload'
import { totpAccess } from 'payload-totp'
import { accountId, hasRole } from '../access'
import { emailError, invalid, post, refuseOtherPage, tooMany } from '../accounts/endpoints'
import { cleanEmail, nameError, passwordError } from '../accounts/rules'
import type { Db } from '../consultations/slots'
import { idOf } from '../consultations/endpoints'
import { requireTx } from '../db/tables'
import { overLimit } from '../db/formRate'
import { inviteToken } from '../email/kinds'
import { mail } from '../email/mail'
import type { Account } from '../payload-types'
import { adminThere, companiesLike, hashToken, inviteFor, roleIn, type Role } from './data'
import { INVITE_DAYS } from './emails'
import { plain } from './plain'

// Company accounts (T1-32, doc 07 4.4 and 4.10). Sales or Admin invites a company from its quote; company admins invite,
// renew, remove and change their own company's people. The last company admin who has joined cannot be removed or made a
// member (G12): every path that could do that locks the company row first, then counts. The one
// exception: an Admin of IEC may take out the last one. When none is left, Sales or Admin makes a member the company admin.

const ROLES: Role[] = ['company_admin', 'member']
const MAILS_AN_HOUR = 10 // for one person, as many as a visitor has over all forms; each invite emails an address nobody has proved yet

const salesOrAdmin = ({ req }: { req: PayloadRequest }) => hasRole(req.user as never, 'admin', 'sales')
export const isSales = async (req: PayloadRequest) => (await totpAccess(salesOrAdmin)({ req })) === true
const signedInSales = async (req: PayloadRequest) => {
  if (!req.user) throw new UnauthorizedError(req.t)
  if (!(await isSales(req))) throw new Forbidden(req.t)
}
const companyPerson = (req: PayloadRequest): Account => {
  if (!req.user) throw new UnauthorizedError(req.t)
  if (!accountId(req.user) || (req.user as unknown as Account).kind !== 'company') throw new Forbidden(req.t)
  refuseOtherPage(req)
  return req.user as unknown as Account
}

const noSuch = () => new APIError('There is no such person or invite in your company.', 404)
const onlyAdmins = () => new APIError('Only a company admin can do this.', 403)
const lastAdmin = () => new APIError('A company needs at least one company admin. Make someone else a company admin first.', 409)
const studentThere = () =>
  new APIError('This email address has a student account, so it cannot join a company. Ask for an invite to another address.', 409)
const noCompany = () => new APIError('There is no such company any more.', 404)
const badLink = () => new APIError('This link does not work any more. If you have joined already, sign in. If not, ask for a new invite.', 400)

// Locks the company row: from here until the commit, nobody else changes who is admin there. Outside a transaction the
// lock would end with the statement, so it refuses: only a drizzle transaction has `rollback`.
// The order everywhere, so that no two can lock each other up: the account, the quote, the company, its members.
// False: there is no such company (any more).
export const lockCompany = async (tx: Db, company: string) => {
  if (!('rollback' in tx)) throw new Error('lockCompany must run inside a transaction')
  return Boolean((await tx.execute(sql`SELECT 1 FROM companies WHERE id = ${company} FOR UPDATE`)).rowCount)
}
const mustBeAdmin = async (tx: Db, company: string, me: string) => {
  const role = await roleIn(tx, company, me)
  if (!role) throw noSuch()
  if (role !== 'company_admin') throw onlyAdmins()
}

// Inside the caller's transaction. A waiting invite for the same address is renewed: a new link, the old one stops.
// `bySales`: they may not change a role as a company admin may, so they read what to do instead.
const invite = async (payload: PayloadRequest['payload'], tx: Db, company: string, email: string, role: Role, bySales: boolean) => {
  const { rowCount } = await tx.execute(sql`
    SELECT 1 FROM company_members m JOIN accounts a ON a.id = m.account_id WHERE m.company_id = ${company} AND a.email = ${email}`)
  if (rowCount) {
    const next = !bySales
      ? ''
      : (await adminsLeft(tx, company))
        ? ' A company admin can change their role.'
        : ' It has no company admin: press "Make company admin" beside their name on the company\'s page.'
    throw new APIError(`This person is in the company already.${next}`, 409)
  }
  const until = new Date(Date.now() + INVITE_DAYS * 86_400_000)
  const { rows } = await tx.execute<{ id: string }>(sql`
    INSERT INTO company_members (company_id, invite_email, member_role, invite_token_hash, invite_expires_at)
    VALUES (${company}, ${email}, ${role}, ${hashToken(inviteToken(payload, company, email, until))}, ${until.toISOString()})
    ON CONFLICT (company_id, invite_email) WHERE account_id IS NULL DO UPDATE SET member_role = excluded.member_role,
      invite_token_hash = excluded.invite_token_hash, invite_expires_at = excluded.invite_expires_at, invite_failed_at = NULL, updated_at = now()
    RETURNING id`)
  return { member: rows[0].id }
}
// Sends it and says how that went. Whoever pressed the button waits for the email service, 10 seconds at most.
const send = async (req: PayloadRequest, id: string, email: string): Promise<string> =>
  ({
    sent: `The invite was sent to ${email}. The link works for ${INVITE_DAYS} days.`,
    waiting: 'The email service did not take the invite yet. We try again by ourselves.',
    lost: `The invite could not be sent to ${email}. Check the address, then send it again.`,
    off: 'Nothing was sent: this site cannot send emails yet.',
  })[await mail(req.payload, 'invite', { id })]

// Nobody's mailbox is filled: 5 invites an hour from one company to one address. Counted before anything is changed, and
// outside the transaction; for a company made in it, on the same connection, so a refusal undoes everything. A 429 would not be shown: `Form` has its own words there.
const notTooMany = async (req: PayloadRequest, company: string, email: string, tx?: Db) => {
  if (await overLimit(req, 'email invite', { max: 5, who: `${company} ${email}`, db: tx })) throw new APIError('5 invites to this address were made in the last hour. Wait an hour, then try again.', 409)
}

const optionalEmail = (req: PayloadRequest, value: unknown): string | null => {
  if (value === undefined || value === null || value === '') return null
  const email = cleanEmail(value)
  invalid({ email: emailError(email, req) })
  return email
}

// Sales or Admin, from a quote request. The first time, the quote becomes a company (named as the quote says); later
// calls add another company admin to it, such as after the only one left, or renew the invite. Locking the quote makes two
// clicks at once one company. `newCompany`: whoever presses sees no company at this quote; true goes on although we may have
// that company already. Anybody can send a quote with any name in it, so its address is invited to a company we have only
// when it is a company admin there already: everybody else has to be typed.
const inviteFromQuote = post('/invite-from-quote', async (req, body) => {
  await signedInSales(req)
  const quote = idOf(body.quote, 'quote request')
  const typed = optionalEmail(req, body.email)
  const { rows: seen } = await req.payload.db.drizzle.execute<{ email: string; company_id: string | null }>(sql`SELECT email, company_id FROM quote_requests WHERE id = ${quote}`)
  if (!seen[0]) throw new APIError('There is no such quote request.', 404)
  const email = typed ?? cleanEmail(seen[0].email)
  const meant = async (db: Db, company: string) => {
    if (await adminThere(db, company, email)) return
    if (typeof body.newCompany === 'boolean' || company !== seen[0].company_id) throw new APIError('This quote was linked to a company meanwhile. Reload the page and look before you invite anybody.', 409)
    invalid({ email: typed ? null : 'Type the address of the new company admin.' })
  }
  if (seen[0].company_id) {
    await meant(req.payload.db.drizzle, seen[0].company_id)
    await notTooMany(req, seen[0].company_id, email)
  }
  const done = await req.payload.db.drizzle.transaction(async (tx) => {
    const { rows } = await tx.execute<{ company_name: string; company_id: string | null }>(sql`
      SELECT company_name, company_id FROM quote_requests WHERE id = ${quote} FOR UPDATE`)
    const [q] = rows
    if (!q) throw new APIError('There is no such quote request.', 404)
    let company = q.company_id
    if (!company) {
      // One at a time, so that two quotes of one company at the same moment do not both find nothing.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('company from a quote', 0))`)
      const like = body.newCompany === true ? [] : await companiesLike(tx, q.company_name, [email, cleanEmail(seen[0].email)])
      if (like.length) throw new APIError(`We may have this company already: ${like.map((c) => `"${plain(c.name)}"`).join(', ')}. Link the quote to it, or invite as a new company all the same.`, 409)
      company = (await tx.execute<{ id: string }>(sql`INSERT INTO companies (name, trusted, blocked) VALUES (${q.company_name}, false, false) RETURNING id`)).rows[0].id
      // `updated_at` stays: the page the button is on is still open, and nothing its form can save has changed.
      await tx.execute(sql`UPDATE quote_requests SET company_id = ${company} WHERE id = ${quote}`)
    } else {
      await lockCompany(tx, company)
      await meant(tx, company)
    }
    if (!seen[0].company_id) await notTooMany(req, company, email, tx)
    return { company, ...(await invite(req.payload, tx, company, email, 'company_admin', true)) }
  })
  return Response.json({ message: await send(req, done.member, email), company: done.company, member: done.member })
})

// Sales or Admin links a quote without a company to one we have, or takes it out again (`company: null`). From then on the
// company's admins see its topic, status and note, so only Sales decides, never the name or address in the quote.
const linkQuote = post('/link-quote', async (req, body) => {
  await signedInSales(req)
  const quote = idOf(body.quote, 'quote request')
  const company = body.company === null ? null : idOf(body.company, 'company')
  const message = await req.payload.db.drizzle.transaction(async (tx) => {
    const { rows } = await tx.execute<{ company_id: string | null }>(sql`SELECT company_id FROM quote_requests WHERE id = ${quote} FOR UPDATE`)
    if (!rows[0]) throw new APIError('There is no such quote request.', 404)
    const now = rows[0].company_id
    if (!company && !now) return 'This quote is in no company.'
    // The company may be deleted by the nightly job at this moment: then it is not there after the wait.
    if (!(await lockCompany(tx, (now ?? company)!))) throw noCompany()
    const name = plain((await tx.execute<{ name: string }>(sql`SELECT name FROM companies WHERE id = ${now ?? company}`)).rows[0].name)
    if (company && now && company !== now) throw new APIError(`Take it out of "${name}" first.`, 409)
    // `updated_at` stays, as above.
    await tx.execute(sql`UPDATE quote_requests SET company_id = ${company} WHERE id = ${quote}`)
    return company ? `The quote is linked to "${name}".` : `The quote is taken out of "${name}".`
  })
  return Response.json({ message })
})

// A company admin for their own company; Sales or Admin for any.
const inviteToCompany = post('/invite', async (req, body) => {
  const me = (await isSales(req)) ? null : companyPerson(req)
  const company = idOf(body.company, 'company')
  const email = cleanEmail(body.email)
  invalid({ email: emailError(email, req), role: ROLES.includes(body.role as Role) ? null : 'Choose company admin or member.' })
  if (me && (await overLimit(req, '/company-members/invite', { who: me.id, max: MAILS_AN_HOUR }))) return tooMany()
  if (!me || (await roleIn(req.payload.db.drizzle, company, me.id)) === 'company_admin') await notTooMany(req, company, email) // anybody else is refused below
  const done = await req.payload.db.drizzle.transaction(async (tx) => {
    const there = await lockCompany(tx, company)
    if (me) await mustBeAdmin(tx, company, me.id)
    else if (!there) throw noCompany()
    return invite(req.payload, tx, company, email, body.role as Role, !me)
  })
  return Response.json({ message: await send(req, done.member, email), member: done.member })
})

// A new link for an invite still waiting; the old one stops working. Sales, Admin, or a company admin of that company.
const resend = post('/resend', async (req, body) => {
  const member = idOf(body.member, 'invite')
  const me = (await isSales(req)) ? null : companyPerson(req)
  if (me && (await overLimit(req, '/company-members/invite', { who: me.id, max: MAILS_AN_HOUR }))) return tooMany()
  const { rows: seen } = await req.payload.db.drizzle.execute<{ company_id: string; invite_email: string }>(sql`
    SELECT company_id, invite_email FROM company_members WHERE id = ${member} AND account_id IS NULL`)
  if (seen[0] && (!me || (await roleIn(req.payload.db.drizzle, seen[0].company_id, me.id)) === 'company_admin')) await notTooMany(req, seen[0].company_id, seen[0].invite_email)
  const email = await req.payload.db.drizzle.transaction(async (tx) => {
    // The company first, as everywhere: the empty-companies job (src/jobs/retention.ts) must not delete it meanwhile.
    const { rows: at } = await tx.execute<{ company_id: string }>(sql`SELECT company_id FROM company_members WHERE id = ${member} AND account_id IS NULL`)
    if (!at[0]) throw noSuch()
    await lockCompany(tx, at[0].company_id)
    if (me) await mustBeAdmin(tx, at[0].company_id, me.id)
    const { rows } = await tx.execute<{ invite_email: string }>(sql`SELECT invite_email FROM company_members WHERE id = ${member} AND account_id IS NULL FOR UPDATE`)
    const [m] = rows
    if (!m) throw noSuch() // joined, withdrawn or deleted meanwhile
    const until = new Date(Date.now() + INVITE_DAYS * 86_400_000)
    await tx.execute(sql`
      UPDATE company_members SET invite_token_hash = ${hashToken(inviteToken(req.payload, at[0].company_id, m.invite_email, until))}, invite_expires_at = ${until.toISOString()},
        invite_failed_at = NULL, updated_at = now() WHERE id = ${member}`)
    return m.invite_email
  })
  return Response.json({ message: `${await send(req, member, email)} The old link no longer works.` })
})

// The company is locked before the caller's own role is read, so two admins removing each other at once end with one.
// `me` is null for Sales and Admin, who have no role there.
const lockAsAdmin = async (tx: Db, me: string | null, member: string) => {
  const { rows } = await tx.execute<{ company_id: string }>(sql`SELECT company_id FROM company_members WHERE id = ${member}`)
  if (!rows[0]) throw noSuch()
  const company = rows[0].company_id
  await lockCompany(tx, company)
  if (me) await mustBeAdmin(tx, company, me)
  const { rows: target } = await tx.execute<{ member_role: Role; account: string | null; joined: boolean }>(sql`
    SELECT member_role, account_id AS account, account_id IS NOT NULL AS joined FROM company_members WHERE id = ${member} FOR UPDATE`)
  if (!target[0]) throw noSuch() // removed meanwhile
  return { company, ...target[0] }
}
const adminsLeft = async (tx: Db, company: string) =>
  (await tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM company_members WHERE company_id = ${company} AND member_role = 'company_admin' AND account_id IS NOT NULL`)).rows[0].n

// Ends the membership only. The person's account stays (it is deleted after 24 months unused, M11). Sales may withdraw
// only an invite nobody has joined with: one statement, so an accept at the same moment wins or loses whole. An Admin also
// takes out somebody who joined, the last company admin too. `invite: true`: only an invite, also for an Admin, so that
// "Withdraw" never takes out whoever joined a moment ago.
const remove = post('/remove', async (req, body) => {
  const member = idOf(body.member, 'person')
  if (await isSales(req)) {
    const { rowCount } = await req.payload.db.drizzle.execute(sql`DELETE FROM company_members WHERE id = ${member} AND account_id IS NULL`)
    if (rowCount) return Response.json({ message: 'The invite is withdrawn. Its link no longer works.' })
    if (!hasRole(req.user as never, 'admin') || body.invite === true) throw noSuch()
    const gone = await req.payload.db.drizzle.transaction(async (tx) => {
      const { rows } = await tx.execute<{ company_id: string }>(sql`SELECT company_id FROM company_members WHERE id = ${member}`)
      if (!rows[0]) throw noSuch()
      await lockCompany(tx, rows[0].company_id)
      return (await tx.execute<{ account: string; company: string }>(sql`
        DELETE FROM company_members WHERE id = ${member} AND account_id IS NOT NULL RETURNING account_id AS account, company_id AS company`)).rows[0]
    })
    if (!gone) throw noSuch() // removed meanwhile
    req.payload.logger.info({ msg: 'an Admin took somebody out of a company', by: req.user!.id, ...gone })
    return Response.json({ message: 'Removed from the company.' })
  }
  const me = companyPerson(req)
  await req.payload.db.drizzle.transaction(async (tx) => {
    const target = await lockAsAdmin(tx, me.id, member)
    if (target.joined && target.member_role === 'company_admin' && (await adminsLeft(tx, target.company)) <= 1) throw lastAdmin()
    await tx.execute(sql`DELETE FROM company_members WHERE id = ${member}`)
  })
  return Response.json({ message: 'Removed from the company.' })
})

// A company admin for their own company. Sales or Admin only to make somebody who joined the company admin while there is
// none. Asked under the lock, so two of them at once make one admin, and an admin who joined a moment ago counts.
const setRole = post('/set-role', async (req, body) => {
  const me = (await isSales(req)) ? null : companyPerson(req)
  const member = idOf(body.member, 'person')
  const role = body.role as Role
  invalid({ role: ROLES.includes(role) ? null : 'Choose company admin or member.' })
  if (!me && role !== 'company_admin') throw new APIError('Only a company admin can make somebody a member.', 403)
  const { account, company } = await req.payload.db.drizzle.transaction(async (tx) => {
    const target = await lockAsAdmin(tx, me && me.id, member)
    if (!me && !target.joined) throw new APIError('This person has not joined yet. Invite the same address as company admin instead.', 409)
    if (!me && (await adminsLeft(tx, target.company))) throw new APIError('This company has a company admin. Only a company admin can change a role there.', 409)
    if (role === 'member' && target.joined && target.member_role === 'company_admin' && (await adminsLeft(tx, target.company)) <= 1) throw lastAdmin()
    await tx.execute(sql`UPDATE company_members SET member_role = ${role}, updated_at = now() WHERE id = ${member}`)
    return target
  })
  if (!me) req.payload.logger.info({ msg: 'Sales or an Admin made a member the company admin', by: req.user!.id, account, company })
  return Response.json({ message: 'The role is changed.' })
})

// The link proves the address. A new person chooses a password (D-309), gets an account and is signed in
// at once. Someone who already has a company account
// joins with it and signs in with their own password. A confirmed student account cannot join a company; an unconfirmed
// one at that address is deleted, as the unconfirmed-accounts job would (src/jobs/cleanUp.ts): it cannot sign in and owns
// nothing, and the link proves the address. Whoever was signed in on this browser is signed out. The link works once.
const accept = post('/accept', async (req, body) => {
  const { payload } = req
  const token = typeof body.token === 'string' ? body.token : ''
  const hash = hashToken(token)
  const waiting = token ? await inviteFor(payload.db.drizzle, hash) : null
  if (!waiting) throw badLink()
  const found = await payload.db.findOne<Account>({ collection: 'accounts', where: { email: { equals: waiting.email } } })
  if (found && found.kind !== 'company' && found._verified) throw studentThere()
  const existing = found?.kind === 'company' ? found : null
  const unconfirmed = found && !existing ? found.id : null
  const given = body.password === undefined || body.password === null ? '' : body.password
  invalid({
    name: existing ? null : nameError(body.name),
    password: !existing ? passwordError(given) : given === '' ? null : 'You have an account already: leave this empty and sign in with your own password.',
  })
  const password = given as string

  const transactionID = await payload.db.beginTransaction()
  const inTx = await createLocalReq({}, payload)
  inTx.transactionID = transactionID ?? undefined
  try {
    const tx = await requireTx(inTx)
    if (unconfirmed) {
      await tx.execute(sql`
        WITH gone AS (DELETE FROM accounts WHERE id = ${unconfirmed} AND kind = 'student' AND _verified = false RETURNING id)
        DELETE FROM signin_log WHERE account_id IN (SELECT id FROM gone)`)
      // Confirmed meanwhile: the address is theirs after all.
      if ((await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${unconfirmed}`)).rowCount) throw studentThere()
    }
    // Deleted meanwhile: the link still works, for a new account.
    if (existing && !(await tx.execute(sql`SELECT 1 FROM accounts WHERE id = ${existing.id} FOR KEY SHARE`)).rowCount) throw new APIError('Please open the link again.', 409)
    // Before the company is locked: making the password hash takes a while.
    const account =
      existing?.id ??
      (
        await payload.create({
          collection: 'accounts',
          req: inTx,
          disableVerificationEmail: true,
          data: { kind: 'company', name: (body.name as string).trim(), email: waiting.email, password, marketingConsent: false, _verified: true, lastSigninAt: new Date().toISOString() },
        })
      ).id
    await lockCompany(tx, waiting.company_id)
    // One statement, and only now certain: a link used twice at the same moment works once, and one that was withdrawn or
    // replaced meanwhile does not work.
    const { rows } = await tx.execute<{ company_id: string; member_role: Role }>(sql`
      UPDATE company_members SET account_id = ${account}, invite_token_hash = NULL, invite_expires_at = NULL, invite_failed_at = NULL, invite_email = NULL, updated_at = now()
      WHERE invite_token_hash = ${hash} AND invite_expires_at > now() AND account_id IS NULL RETURNING company_id, member_role`)
    const [m] = rows
    if (!m) throw badLink()
    await payload.db.commitTransaction(transactionID!)
  } catch (err) {
    await payload.db.rollbackTransaction(transactionID!)
    // Whatever went wrong, such as the address taken by the same link a moment ago: a link that is over says so.
    if (!(await inviteFor(payload.db.drizzle, hash))) throw badLink()
    const code = (err as { code?: string; cause?: { code?: string } }).code ?? (err as { cause?: { code?: string } }).cause?.code
    // Another invite to this new address was accepted a moment ago. This one still waits; the page would say the same.
    if (err instanceof ValidationError && err.data.errors.some((e) => e.path === 'email')) {
      throw new APIError('This address has an account already. Open the link again to join, then sign in with your own password.', 409)
    }
    if (code === '23505') throw new APIError('You are in this company already.', 409)
    throw err
  }

  if (existing) {
    const gone = generateExpiredPayloadCookie({ collectionAuthConfig: payload.collections.accounts.config.auth, cookiePrefix: payload.config.cookiePrefix })
    return Response.json({ message: 'You joined the company. Sign in with your own password.', signedIn: false }, { headers: { 'Set-Cookie': gone } })
  }
  // Through Payload's login, so the session, the sign-in log and the last sign-in date are the usual ones.
  const { token: session } = await loginOperation({ collection: payload.collections.accounts, data: { email: waiting.email, password }, req })
  const cookie = generatePayloadCookie({ collectionAuthConfig: payload.collections.accounts.config.auth, cookiePrefix: payload.config.cookiePrefix, token: session! })
  return Response.json({ message: 'Welcome. Your company account is ready.', signedIn: true }, { headers: { 'Set-Cookie': cookie } })
})

export const companyEndpoints = [inviteFromQuote, linkQuote, inviteToCompany, resend, remove, setRole, accept]
