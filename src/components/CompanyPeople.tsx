import { sql } from '@payloadcms/db-postgres'
import type { UIFieldServerProps } from 'payload'
import { hasRole } from '../access'
import { cleanEmail } from '../accounts/rules'
import { companiesLike, membersOf, quotesOf, type Like } from '../companies/data'
import { isSales } from '../companies/endpoints'
import { plain } from '../companies/plain'
import { isId } from '../consultations/endpoints'
import { irishTime } from '../consultations/rules'
import { oldQuote } from '../jobs/due'
import { periodsOf } from '../jobs/retention'
import { CompanyDesk, QuoteDesk } from './InviteCompany'

// The two boxes of Sales: on a company's page its people and quotes, on a quote's page its company. Payload draws a field for
// whoever may open the page, so each asks for role and 2-step itself. The buttons are in InviteCompany.tsx; the endpoints
// behind them ask again.

const day = new Intl.DateTimeFormat('en-IE', { day: 'numeric', month: 'long', timeZone: 'Europe/Dublin' })
const longDay = new Intl.DateTimeFormat('en-IE', { dateStyle: 'long', timeZone: 'Europe/Dublin' })
const many = (n: number, one: string, more = `${one}s`) => `${n} ${n === 1 ? one : more}`
type Props = Pick<UIFieldServerProps, 'data' | 'payload' | 'req'>

export const CompanyPeople = async ({ data, payload, req }: Props) => {
  const id: unknown = data?.id
  if (!isId(id) || !(await isSales(req))) return null
  const db = payload.db.drizzle
  const now = new Date()
  const old = oldQuote(now, await periodsOf(payload))
  const { rows } = await db.execute<{ name: string; old: number }>(sql`
    SELECT name, (SELECT count(*)::int FROM quote_requests WHERE company_id = ${id} AND ${old}) AS old FROM companies WHERE id = ${id}`)
  if (!rows[0]) return null
  const [people, quotes] = [await membersOf(db, id, ''), await quotesOf(db, id)]
  const joined = people.filter((p) => p.joined)
  const admins = joined.filter((p) => p.role === 'company_admin')
  const open = people.filter((p) => !p.joined && new Date(p.expiresAt!) > now)
  const name = plain(rows[0].name)

  // What an Admin is asked before somebody who joined is taken out.
  const ask = (p: (typeof people)[number]) =>
    [
      `Take ${plain(p.name ?? '')} (${p.email}) out of "${name}"? They will not see its quotes and people any more. Their login stays, and a new invite brings them back.`,
      admins.length === 1 && admins[0] === p && 'They are the only company admin.',
      joined.length === 1 &&
        (rows[0].old
          ? `Nobody else has joined, and ${many(rows[0].old, 'request')} of this company ${rows[0].old === 1 ? 'is' : 'are'} older than the time we keep requests. Nothing holds ${rows[0].old === 1 ? 'it' : 'them'} any more: deleted the next night, for ever.`
          : 'Nobody else has joined. No request of this company is old enough to be deleted the next night.'),
      open.length > 0 && `These invites still wait, and whoever has the link can join: ${open.map((i) => i.email).join(', ')}. Withdraw them on this page if they should not.`,
    ]
      .filter(Boolean)
      .join('\n\n')

  return (
    <CompanyDesk
      company={id}
      name={name}
      noAdmin={!admins.length}
      people={people.map((p) => ({
        id: p.id,
        name: p.name,
        email: p.email,
        role: p.role === 'company_admin' ? 'Company admin' : 'Member',
        state: p.joined
          ? 'Joined'
          : p.failedAt
            ? `The invite email may not have arrived (${day.format(new Date(p.failedAt))}). If the address is right, send a new link. If not, withdraw this invite and invite the right address.`
            : `${new Date(p.expiresAt!) > now ? 'Invited until' : 'Not joined, the invite ended on'} ${longDay.format(new Date(p.expiresAt!))}`,
        joined: p.joined,
        ask: p.joined && hasRole(req.user, 'admin') ? ask(p) : null,
        lead:
          p.joined && !admins.length
            ? `Make ${plain(p.name ?? '')} (${p.email}) the company admin of "${name}"? They will see all its quotes and people, and can invite people and take them out.\n\nPhone the company first.`
            : null,
      }))}
      quotes={quotes.map((q) => ({ id: q.id, text: `${q.topic}, ${irishTime(q.sentAt)}`, status: q.status }))}
    />
  )
}

type Quote = { company_name: string; email: string; old: boolean; company: string | null; name: string | null; joined: number; open: number; until: string | null; over: number; ended: string | null; failed: number; failed_at: string | null }
const standing = (q: Quote) =>
  [
    q.joined ? `${many(q.joined, 'person', 'people')} joined` : 'nobody joined yet',
    q.open && `${many(q.open, 'invite')} waiting until ${day.format(new Date(q.until!))}`,
    q.over && `${many(q.over, 'invite')} ended on ${day.format(new Date(q.ended!))}`,
    q.failed && `${many(q.failed, 'invite')} may not have arrived (${day.format(new Date(q.failed_at!))})`,
  ]
    .filter(Boolean)
    .join(', ')

export const QuoteCompany = async ({ data, payload, req }: Props) => {
  const id: unknown = data?.id
  if (!isId(id) || !(await isSales(req))) return null
  const db = payload.db.drizzle
  const old = oldQuote(new Date(), await periodsOf(payload))
  const { rows } = await db.execute<Quote>(sql`
    SELECT q.company_name, q.email, q.old, c.id AS company, c.name, m.* FROM (SELECT *, coalesce(${old}, false) AS old FROM quote_requests WHERE id = ${id}) q
    LEFT JOIN companies c ON c.id = q.company_id
    CROSS JOIN LATERAL (
      SELECT count(account_id)::int AS joined,
        (count(*) FILTER (WHERE state = 'open'))::int AS open, max(invite_expires_at) FILTER (WHERE state = 'open') AS until,
        (count(*) FILTER (WHERE state = 'over'))::int AS over, max(invite_expires_at) FILTER (WHERE state = 'over') AS ended,
        (count(*) FILTER (WHERE state = 'failed'))::int AS failed, max(invite_failed_at) AS failed_at
      FROM (SELECT *, CASE WHEN account_id IS NULL THEN CASE WHEN invite_failed_at IS NOT NULL THEN 'failed' WHEN invite_expires_at > now() THEN 'open' ELSE 'over' END END AS state
        FROM company_members WHERE company_id = c.id) i) m`)
  const [q] = rows
  if (!q) return null
  const like: Like[] = q.company ? [] : await companiesLike(db, q.company_name, [cleanEmail(q.email)])
  return (
    <QuoteDesk
      quote={id}
      from={plain(q.company_name)}
      email={q.email}
      old={q.old}
      company={q.company ? { id: q.company, name: plain(q.name!), standing: standing(q) } : null}
      like={like.map((c) => ({ id: c.id, name: plain(c.name), why: c.by_name ? 'the same name' : 'somebody with this address is in it' }))}
    />
  )
}
