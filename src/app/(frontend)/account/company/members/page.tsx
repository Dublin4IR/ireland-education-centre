import { notFound } from 'next/navigation'
import { UUID } from '../../../../../collections/SavedItems'
import { membersOf, membershipsOf } from '../../../../../companies/data'
import { loginOf } from '../../../../../typed'
import { ForStudent } from '../../_lib/Form'
import { one, type Query } from '../../_lib/next'
import { companyPerson } from '../../_lib/session'
import { Time } from '../../_lib/Time'
import { InviteForm, MemberActions } from '../forms'
import { companyText as t } from '../text'

export const metadata = { title: t.members.title }

const m = t.members

// The people of one company and its waiting invites, for its company admins only. Anyone else, also an admin of another
// company, gets the same "not found" as for a company that does not exist.
export default async function MembersPage({ searchParams }: { searchParams: Query }) {
  const company = one((await searchParams).company)
  const path = company && UUID.test(company) ? `/account/company/members?company=${company}` : '/account/company'
  const { payload, user } = await companyPerson(path)
  const db = payload.db.drizzle
  const mine = company && UUID.test(company) ? (await membershipsOf(db, user.id)).find((c) => c.company === company && c.role === 'company_admin') : undefined
  if (!mine) notFound()
  const people = await membersOf(db, mine.company, user.id)
  const now = new Date()
  return (
    <>
      <ForStudent id={user.id} login={loginOf(user)} />
      <p>
        <a href="/account/company">{m.back}</a>
      </p>
      <h1>{m.title}</h1>
      <p style={{ overflowWrap: 'anywhere' }}>{mine.name}</p>
      <p>{m.lastAdmin}</p>
      <table>
        <thead>
          <tr>
            <th scope="col">{m.name}</th>
            <th scope="col">{m.email}</th>
            <th scope="col">{m.role}</th>
            <th scope="col">{m.state}</th>
            <th scope="col">{m.actions}</th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id}>
              <td style={{ overflowWrap: 'anywhere' }}>
                <span>{p.name ?? m.notJoined}</span> {p.you ? m.you : null}
              </td>
              <td style={{ overflowWrap: 'anywhere' }}>{p.email}</td>
              <td>{m.roles[p.role]}</td>
              <td>
                {p.joined ? m.joined : p.expiresAt && new Date(p.expiresAt) > now ? (
                  <span>
                    {m.waiting} <Time at={p.expiresAt} />
                  </span>
                ) : (
                  m.expired
                )}
              </td>
              <td>
                <MemberActions member={p.id} who={p.email} role={p.role} joined={p.joined} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>{m.invite}</h2>
      <InviteForm company={mine.company} />
    </>
  )
}
