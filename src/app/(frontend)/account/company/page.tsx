import { UUID } from '../../../../collections/SavedItems'
import { membershipsOf, quotesOf } from '../../../../companies/data'
import { SignOut } from '../_lib/forms'
import { one, type Query } from '../_lib/next'
import { Typed } from '../_lib/parts'
import { companyPerson } from '../_lib/session'
import { Time } from '../_lib/Time'
import { companyText as t } from './text'

export const metadata = { title: t.home.title }

// Company home (T1-32): for each company the person is in, a company admin sees its quote requests with IEC's status
// and note (read only) and a link to its people; a member sees that the account is ready.
export default async function CompanyHome({ searchParams }: { searchParams: Query }) {
  // What just happened, with the id of the company: after joining, giving up the admin role or leaving.
  const query = await searchParams
  const [what, id] = (['joined', 'member', 'left'] as const).map((key) => [key, one(query[key])] as const).find(([, value]) => value && UUID.test(value)) ?? []
  const { payload, user } = await companyPerson(what ? `/account/company?${what}=${id}` : '/account/company')
  const db = payload.db.drizzle
  const companies = await membershipsOf(db, user.id)
  // Said only when it is so: anybody can write such an address.
  const mine = companies.find((c) => c.company === id)
  const news =
    what === 'left' ? !mine && t.home.left : what === 'joined' ? mine && t.home.joined(mine.name) : what === 'member' && mine?.role === 'member' && t.home.nowMember(mine.name)
  const quotes = await Promise.all(companies.map((c) => (c.role === 'company_admin' ? quotesOf(db, c.company) : [])))
  return (
    <>
      <h1>{t.home.title}</h1>
      {news ? (
        <p role="status" style={{ overflowWrap: 'anywhere' }}>
          {news}
        </p>
      ) : null}
      {/* Right after leaving the only company, `news` says it: no word of a new invite beside that. */}
      {companies.length || news ? null : <p>{t.home.none}</p>}
      {companies.map((c, i) => (
        <section key={c.company} aria-labelledby={`company-${i}`}>
          <h2 id={`company-${i}`} style={{ overflowWrap: 'anywhere' }}>
            {c.name}
          </h2>
          {c.role !== 'company_admin' ? (
            <p>{t.home.ready}</p>
          ) : (
            <>
              <p>
                <a href={`/account/company/members?company=${c.company}`}>{t.home.people}</a>
              </p>
              <h3>{t.home.quotes}</h3>
              {quotes[i].length ? (
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t.home.sent}</th>
                      <th scope="col">{t.home.topic}</th>
                      <th scope="col">{t.home.status}</th>
                      <th scope="col">{t.home.note}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {quotes[i].map((q) => (
                      <tr key={q.id}>
                        <td>
                          <Time at={q.sentAt} />
                        </td>
                        <td style={{ overflowWrap: 'anywhere' }}>{q.topic}</td>
                        <td>{t.statuses[q.status] ?? q.status}</td>
                        <td>{q.note ? <Typed>{q.note}</Typed> : t.home.noNote}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p>{t.home.noQuotes}</p>
              )}
            </>
          )}
        </section>
      ))}
      <p>
        <a href="/account/company/settings">{t.home.settings}</a>
      </p>
      <SignOut />
    </>
  )
}
