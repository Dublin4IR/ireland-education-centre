'use client'

import { useFormFields } from '@payloadcms/ui'
import { useRouter } from 'next/navigation'
import { useRef, useState, type KeyboardEvent } from 'react'
import { plain } from '../companies/plain'

// The buttons of Sales on a quote and on a company (system design 4.4). CompanyPeople.tsx reads what they show. The endpoints
// check the role and 2-step themselves. Whatever emails somebody, or shows or takes away something, asks first.

type Said = { kind: 'status' | 'alert'; text: string } | null

// Also for an answer without words of ours, such as a time-out on the way.
const NO_ANSWER = 'No answer came from the server. It may have been done all the same: reload this page and look before you try again.'

// One request at a time; the answer, or the server's reason, is shown under the buttons. What the page shows is then read
// again, but not over something typed in Payload's own form around these boxes: that would be lost.
const useCall = () => {
  const [said, setSaid] = useState<Said>(null)
  const [refused, setRefused] = useState<{ newCompany?: boolean; email?: string } | null>(null) // what was sent, when the server said 409
  const busy = useRef(false)
  const router = useRouter()
  // `openedVersion` is no box: OpenedVersion.tsx puts it there.
  const typed = useFormFields(([fields]) => Object.entries(fields ?? {}).some(([path, f]) => path !== 'openedVersion' && (f.value ?? '') !== (f.initialValue ?? '')))
  const call = async (path: string, body: object, ask: string): Promise<boolean> => {
    if (busy.current || !window.confirm(ask)) return false
    busy.current = true
    setSaid({ kind: 'status', text: 'One moment...' })
    const res = await fetch(`/api/company-members/${path}`, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null)
    const answer = await res?.json().catch(() => null)
    busy.current = false
    const words = res?.ok ? answer?.message : (answer?.errors?.[0]?.data?.errors?.[0]?.message ?? answer?.errors?.[0]?.message)
    const worked = Boolean(res?.ok && words)
    setRefused(res?.status === 409 ? body : null)
    setSaid({ kind: worked ? 'status' : 'alert', text: (words ?? NO_ANSWER) + (worked && typed ? ' Save what you typed, then reload this page to see the change.' : '') })
    if (worked && !typed) router.refresh()
    return worked
  }
  const shown = (
    <>
      <div role="status">{said?.kind === 'status' && <p>{said.text}</p>}</div>
      <div role="alert">{said?.kind === 'alert' && <p>{said.text}</p>}</div>
    </>
  )
  return { call, refused, setSaid, shown }
}

// Payload's own form is around these boxes: Enter would save that form.
const onEnter = (act: () => unknown) => (e: KeyboardEvent) => {
  if (e.key !== 'Enter') return
  e.preventDefault()
  void act()
}
// `minWidth`: a fieldset grows with its content otherwise, and a wide table in it could not scroll.
const box = { minWidth: 0, margin: '1.5rem 0', padding: '0.5rem 1rem 1rem' }
const part = { margin: '1rem 0 0.25rem' }
const page = (list: 'companies' | 'quote-requests', id: string) => `/admin/collections/${list}/${id}`
const askAdmin = (email: string, name: string) => `Invite ${email} as a company admin of "${name}"? They will see all its quotes and people, and can take out its admins.`

type Call = ReturnType<typeof useCall>
const InviteAdmin = ({ company, name, desk: { call, setSaid } }: { company: string; name: string; desk: Call }) => {
  const [email, setEmail] = useState('')
  const to = email.trim()
  const send = async () => {
    if (!to) return setSaid({ kind: 'alert', text: 'Type the address of the new company admin.' })
    if (await call('invite', { company, email: to, role: 'company_admin' }, askAdmin(to, name))) setEmail('')
  }
  return (
    <p style={part}>
      <label htmlFor="invite-company-email">Address of a new company admin</label>{' '}
      <input id="invite-company-email" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} onKeyDown={onEnter(send)} />{' '}
      <button type="button" onClick={send}>
        Invite as company admin
      </button>
    </p>
  )
}

// `ask`, `lead`: the question before "Take out" and "Make company admin"; null: no such button.
type Person = { id: string; name: string | null; email: string; role: string; state: string; joined: boolean; ask: string | null; lead: string | null }
export const CompanyDesk = ({ company, name, noAdmin, people, quotes }: { company: string; name: string; noAdmin: boolean; people: Person[]; quotes: { id: string; text: string; status: string }[] }) => {
  const desk = useCall()
  const { call, shown } = desk
  return (
    <>
      <fieldset style={box}>
        <legend>People</legend>
        {noAdmin && (
          <p>
            <strong>This company has no company admin.</strong>
          </p>
        )}
        {people.length > 0 && (
          <div role="region" aria-label="People" tabIndex={0} style={{ overflowX: 'auto' }}>
            <table cellPadding={6}>
              <thead>
                <tr style={{ textAlign: 'left' }}>
                  <th scope="col">Name</th>
                  <th scope="col">Address</th>
                  <th scope="col">Role</th>
                  <th scope="col">Joined or invited</th>
                  <td />
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id}>
                    <td>{p.name}</td>
                    <td>{p.email}</td>
                    <td>{p.role}</td>
                    <td style={{ minWidth: '18em' }}>{p.state}</td>
                    <td>
                      {!p.joined && (
                        <>
                          <button type="button" aria-label={`Send a new link: ${p.email}`} onClick={() => call('resend', { member: p.id }, `Email a new link to ${p.email}? The old link stops working.`)}>
                            Send a new link
                          </button>{' '}
                          <button type="button" aria-label={`Withdraw: ${p.email}`} onClick={() => call('remove', { member: p.id, invite: true }, `Withdraw the invite to ${p.email}? Its link stops working.`)}>
                            Withdraw
                          </button>
                        </>
                      )}
                      {p.lead && (
                        <button type="button" aria-label={`Make company admin: ${p.email}`} onClick={() => call('set-role', { member: p.id, role: 'company_admin' }, p.lead!)}>
                          Make company admin
                        </button>
                      )}{' '}
                      {p.ask && (
                        <button type="button" aria-label={`Take out: ${p.email}`} onClick={() => call('remove', { member: p.id }, p.ask!)}>
                          Take out
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <InviteAdmin company={company} name={name} desk={desk} />
        {shown}
      </fieldset>
      <fieldset style={box}>
        <legend>Quotes</legend>
        {quotes.length ? (
          <ul>
            {quotes.map((q) => (
              <li key={q.id}>
                <a href={page('quote-requests', q.id)}>{q.text}</a> ({q.status})
              </li>
            ))}
          </ul>
        ) : (
          <p>No quotes.</p>
        )}
        {quotes.length === 200 && <p>Only the newest 200 are shown.</p>}
      </fieldset>
    </>
  )
}

type Found = { id: string; name: string; why: string }
type QuoteProps = { quote: string; from: string; email: string; old: boolean; company: { id: string; name: string; standing: string } | null; like: Found[] }
export const QuoteDesk = (props: QuoteProps) => {
  const desk = useCall()
  const { quote, from, old, company } = props
  const takeOut = () =>
    desk.call(
      'link-quote',
      { quote, company: null },
      `${old ? 'This request is older than the time we keep requests: once it is out, it will be deleted the next night, for ever.\n\n' : ''}Take the quote of "${from}" out of "${company!.name}"? The admins of "${company!.name}" will not see it any more.`,
    )
  return (
    <fieldset style={box}>
      <legend>Company account</legend>
      {company ? (
        <>
          <p>
            <a href={page('companies', company.id)}>{company.name}</a>: {company.standing}
          </p>
          <InviteAdmin company={company.id} name={company.name} desk={desk} />
          <p>
            <button type="button" onClick={takeOut}>
              Take this quote out of the company
            </button>
          </p>
        </>
      ) : (
        <NoCompany {...props} desk={desk} />
      )}
      {desk.shown}
    </fieldset>
  )
}

const NoCompany = ({ quote, from, email, like, desk: { call, refused, setSaid } }: QuoteProps & { desk: Call }) => {
  const [other, setOther] = useState('')
  const [word, setWord] = useState('')
  const [found, setFound] = useState<Found[] | null>(null)
  // `newCompany` goes on although we may have the company: only once the hint about this same address was on the screen. The
  // page's own is about the address in the quote; the server's about the one it has just refused.
  const invite = () => {
    const to = other.trim()
    const sure = (!to && like.length > 0) || (refused?.newCompany !== undefined && (refused.email ?? '') === to)
    return call(
      'invite-from-quote',
      { quote, newCompany: sure, ...(to && { email: to }) },
      `${sure ? 'We may have this company already. ' : ''}Make a new company "${from}" and email an invite to ${to || email} as its company admin?`,
    )
  }
  const link = (c: Found) => call('link-quote', { quote, company: c.id }, `Link the quote of "${from}" to "${c.name}"? The admins of "${c.name}" will see the topic, the status and your note, not the message.`)
  const search = async () => {
    if (!word.trim()) return
    const query = new URLSearchParams({ 'where[name][like]': word.trim(), limit: '10', depth: '0', sort: 'name', 'select[name]': 'true', 'select[createdAt]': 'true' })
    const res = await fetch(`/api/companies?${query}`, { credentials: 'same-origin' }).catch(() => null)
    const docs: { id: string; name: string; createdAt: string }[] | undefined = res?.ok ? (await res.json().catch(() => null))?.docs : undefined
    if (!docs) return setSaid({ kind: 'alert', text: 'The search did not work. Try again.' })
    setSaid(null)
    setFound(docs.map((c) => ({ id: c.id, name: plain(c.name), why: `made ${new Date(c.createdAt).toLocaleDateString('en-IE', { dateStyle: 'long' })}` })))
  }
  const list = (of: Found[]) => (
    <ul>
      {of.map((c) => (
        <li key={c.id}>
          <a href={page('companies', c.id)} target="_blank" rel="noreferrer">
            {c.name}
          </a>{' '}
          ({c.why}){' '}
          <button type="button" aria-label={`Link to this company: ${c.name}`} onClick={() => link(c)}>
            Link to this company
          </button>
        </li>
      ))}
    </ul>
  )
  return (
    <>
      <p>No company yet.</p>
      {like.length > 0 && (
        <>
          <p>
            <strong>We may have this company already:</strong>
          </p>
          {list(like)}
        </>
      )}
      <h4 style={part}>Invite as a new company</h4>
      <p>
        <label htmlFor="invite-company-email">Another address (optional). Empty: {email}</label>{' '}
        <input id="invite-company-email" type="email" autoComplete="off" value={other} onChange={(e) => setOther(e.target.value)} onKeyDown={onEnter(invite)} />{' '}
        <button type="button" onClick={invite}>
          Invite as a new company
        </button>
      </p>
      <h4 style={part}>This company has an account</h4>
      <p>
        <label htmlFor="find-company">Name of the company</label>{' '}
        <input id="find-company" type="search" autoComplete="off" value={word} onChange={(e) => setWord(e.target.value)} onKeyDown={onEnter(search)} />{' '}
        <button type="button" onClick={search}>
          Search
        </button>
      </p>
      <div role="status">{found && (found.length ? list(found) : <p>No company with this name.</p>)}</div>
    </>
  )
}
