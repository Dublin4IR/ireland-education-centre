'use client'

import { useRouter } from 'next/navigation'
import { useRef, useState, type ReactNode } from 'react'
import type { findPerson } from '../leads/person'

type Found = Awaited<ReturnType<typeof findPerson>>
type Company = NonNullable<Found['account']>['companies'][number]

const PERSON = '/api/leads/privacy/person'
const LEADS = '/api/leads/privacy' // quotes and sign-ups alone
const NO_ANSWER = {
  find: 'No answer came from the server. Check your connection and press Find again.',
  done: 'No answer came from the server. It may have been done all the same: reload this page and look at the list "Exports and deletions" before you try again.',
}
const day = (at: string | null) => at?.slice(0, 10) ?? 'not known'
const words = (key: string) => key.replaceAll('_', ' ')
const UNTIL = 'until the legal period in the retention settings ends (tier 2, counted from the day the application closed)'

// Hands the file to the browser as a download. It is kept nowhere: the address is taken back at once.
const save = (file: Blob, format: string) => {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = `iec-privacy-request-${new Date().toISOString().slice(0, 10)}.${format}`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

const List = ({ of }: { of: ReactNode[] }) => (
  <ul>
    {of.filter(Boolean).map((line, i) => (
      <li key={i}>{line}</li>
    ))}
  </ul>
)

const leaves = ({ name, lastPerson, lastAdmin }: Company) =>
  lastPerson
    ? `This is the last person in the company ${name}. The company record stays, and is deleted automatically after it has been empty for 12 months, or the period in the retention settings.`
    : lastAdmin
      ? `This is the only company admin of ${name}, and other people are still in it. Sales or an Admin must then invite a new company admin.`
      : `The company ${name} and the other people in it stay.`

// What the delete takes and what it leaves (doc 07 7.1 and 7.2).
const WhatHappens = ({ found }: { found: Found }) => {
  const { kind, emailConfirmed, counts: n, companies } = found.account!
  const kept = found.papers.filter((p) => p.stays).length
  const sent = n.openApplications + n.closedApplications
  const quotesStay = found.quoteRequests.filter((q) => q.stays).length
  const withLeads = kind === 'student' && emailConfirmed
  return (
    <>
      <h4>What goes</h4>
      <List
        of={[
          `The account, its sessions and ${n.signIns} sign-in record(s).`,
          kind === 'company' && 'The place in each company.',
          kind === 'student' && `${n.savedItems} saved item(s), ${n.messages} message(s) and ${n.draftApplications} application(s) not sent.`,
          kind === 'student' && `${found.papers.length - kept} paper(s), with their files.`,
          n.futureBookings > 0 && `${n.futureBookings} consultation(s) still to come: the time is withdrawn and the Adviser is told.`,
          sent > 0 && 'The answers and notes in the applications that were sent.',
          withLeads && `${found.quoteRequests.length - quotesStay} quote request(s) and ${found.signups.length} sign-up(s) with this address.`,
        ]}
      />
      <h4>What stays</h4>
      <List
        of={[
          sent > 0 && `A short record of ${sent} sent application(s): name, email, course, dates and outcome, ${UNTIL}. ${n.openApplications} still open will be closed as withdrawn.`,
          kept > 0 && `${kept} proof(s) of enrolment, ${UNTIL}.`,
          !withLeads && found.quoteRequests.length + found.signups.length > 0 && `Quote requests and sign-ups with this address${kind === 'student' ? ', because nobody confirmed that the account belongs to it' : ''}. They have their own button above.`,
          withLeads && quotesStay > 0 && `${quotesStay} quote request(s) that became a company.`,
          ...companies.map(leaves),
          !sent && !kept && !companies.length && 'Nothing else of the account.',
        ]}
      />
    </>
  )
}

// Plain form: labels, buttons, keyboard only. Each step asks the server, which checks Admin and 2-step again. Nothing
// typed here goes into a URL, and nothing is logged by this page.
export const LeadsPrivacyForm = () => {
  const router = useRouter() // refresh() brings the new line into the list below, and keeps what is typed here
  const [email, setEmail] = useState('')
  const [came, setCame] = useState(false)
  // The rows shown belong to the address they were found for, kept with them. Export and delete use that address, never
  // what is in the box now.
  const [found, setFound] = useState<(Found & { email: string }) | null>(null)
  const [typedAgain, setTypedAgain] = useState('')
  const [reference, setReference] = useState('') // of this request: emptied with the result, so it never goes with another person
  const [asking, setAsking] = useState<'account' | 'leads' | null>(null) // the second step of a delete
  const [message, setMessage] = useState<{ kind: 'status' | 'alert'; text: string } | null>(null)
  const [busy, setBusy] = useState(false) // from the click until the answer: the whole form is locked
  const ticked = useRef(false) // `came` as of now, for an answer that arrives later
  const running = useRef(false) // the same, but at once: two clicks in one moment cannot both pass

  // One request at a time. Returns the answer, or null after saying what went wrong.
  // An answer without words of ours, such as a time-out on the way, is no answer: an export or a delete may have been done.
  const call = async <T,>(url: string, action: 'find' | 'export' | 'delete', address: string, more: object, read: (res: Response) => Promise<T>) => {
    if (running.current) return null
    running.current = true
    setBusy(true)
    setMessage(null)
    const noAnswer = action === 'find' ? NO_ANSWER.find : NO_ANSWER.done
    try {
      const res = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: address, action, requestCameFromThisAddress: came, ...more }), // the tick is needed to get here
      })
      if (res.ok) return await read(res)
      const body = await res.json().catch(() => null)
      setMessage({ kind: 'alert', text: body?.errors?.[0]?.data?.errors?.[0]?.message ?? body?.errors?.[0]?.message ?? noAnswer })
    } catch {
      setMessage({ kind: 'alert', text: noAnswer })
    } finally {
      running.current = false
      setBusy(false)
    }
    return null
  }
  const ask = (step: typeof asking) => {
    setTypedAgain('')
    setAsking(step)
  }
  const reset = () => {
    setFound(null)
    setReference('')
    ask(null)
  }
  const find = async (event: { preventDefault: () => void }) => {
    event.preventDefault()
    if (running.current || !came) return
    reset()
    const address = email
    const body = await call(PERSON, 'find', address, {}, (res) => res.json() as Promise<Found>)
    if (!body || !ticked.current) return // the tick was taken back while the answer was on its way: show nothing
    setFound({ ...body, email: address })
    if (!body.account && !body.caseRecords.length && !body.companyInvites && !body.quoteRequests.length && !body.signups.length) setMessage({ kind: 'status', text: 'Nothing is held for that address.' })
  }
  const exportAs = async (format: 'json' | 'pdf') => {
    const file = found && came && (await call(PERSON, 'export', found.email, { format, reference }, (res) => res.blob()))
    if (!file) return
    save(file, format)
    router.refresh()
    setMessage({ kind: 'status', text: 'The file was downloaded. IEC keeps no copy: send it to the person, then delete it from this computer.' })
  }
  const eraseLeads = async () => {
    const body = found && came && (await call(LEADS, 'delete', found.email, { reference }, (res) => res.json()))
    if (!body) return
    reset()
    router.refresh()
    setMessage({ kind: 'status', text: `Deleted ${body.deleted.quoteRequests} quote request(s) and ${body.deleted.signups} sign-up(s). This cannot be undone.` })
  }
  const eraseAccount = async (event: { preventDefault: () => void }) => {
    event.preventDefault()
    const body = found?.account && came && (await call(PERSON, 'delete', found.email, { account: found.account.id, emailConfirmed: found.account.emailConfirmed, createdAt: found.account.createdAt, typedAgain, reference }, (res) => res.json()))
    if (!body) return
    reset()
    router.refresh()
    setMessage({ kind: 'status', text: 'The account was deleted. This cannot be undone. Search again to see what stays.' })
  }
  const account = found?.account
  const leads = found ? found.quoteRequests.length + found.signups.length : 0
  const onlyLeads = !account && !found?.caseRecords.length && !found?.companyInvites
  const anything = !!found && (!onlyLeads || leads > 0)

  return (
    <>
      <p>
        Check that the request really came from the address, for example by replying to it, then tick the box. Each step is checked again by the server. Only an Admin with 2-step login can use this. Staff logins are not covered here.
      </p>
      <form onSubmit={find}>
        <p>
          <label htmlFor="privacy-email">Email address of the person</label>
          <br />
          <input id="privacy-email" name="email" type="email" required autoComplete="off" value={email} disabled={busy} onChange={(e) => (setEmail(e.target.value), setCame((ticked.current = false)), reset())} />
        </p>
        <p>
          <input id="privacy-came" name="came" type="checkbox" checked={came} disabled={busy} onChange={(e) => (setCame((ticked.current = e.target.checked)), e.target.checked || reset())} />{' '}
          <label htmlFor="privacy-came">I checked that this request came from this address</label>
        </p>
        <p>
          <button type="submit" disabled={busy || !email || !came}>
            Find
          </button>
        </p>
      </form>
      {message && <p role={message.kind}>{message.text}</p>}
      {anything && (
        <section aria-labelledby="privacy-found">
          <h2 id="privacy-found">What is held for {found.email}</h2>
          <p>
            <label htmlFor="privacy-reference">Request reference, needed to export or delete</label>
            <br />
            <input id="privacy-reference" name="reference" type="text" required autoComplete="off" aria-describedby="privacy-reference-hint" value={reference} disabled={busy} onChange={(e) => setReference(e.target.value)} />
            <br />
            <small id="privacy-reference-hint">The number you gave this request. Not a name, an email address or a phone number.</small>
          </p>
          <p>
            <button type="button" disabled={busy} onClick={() => exportAs('json')}>
              Export as JSON
            </button>{' '}
            <button type="button" disabled={busy} onClick={() => exportAs('pdf')}>
              Export as PDF
            </button>
          </p>
          <p>The file holds what is listed below, but not the papers themselves: only their names. Of quote requests and short records it holds the newest 100, and the total.</p>
          {account && (
            <>
              <h3>{account.kind === 'student' ? 'Student account' : 'Company person'}</h3>
              {!account.emailConfirmed && <p>Nobody confirmed this address, so someone else may have made the account. The export leaves its name and date of birth out.</p>}
              <List
                of={[
                  `Made ${day(account.createdAt)}, last signed in ${account.lastSigninAt ? day(account.lastSigninAt) : 'never'}, email ${account.emailConfirmed ? 'confirmed' : 'not confirmed'}`,
                  account.kind === 'student' &&
                    `Applications: ${account.counts.draftApplications} not sent, ${account.counts.openApplications} open, ${account.counts.closedApplications} closed`,
                  account.kind === 'student' && `${account.counts.consultations} consultation(s), ${account.counts.messages} message(s), ${account.counts.savedItems} saved item(s)`,
                  ...account.companies.map((c) => `In the company ${c.name}`),
                ]}
              />
            </>
          )}
          {found.papers.length > 0 && (
            <>
              <h3>Papers</h3>
              <p>Opening one is written to the document access log. The link works for five minutes.</p>
              <List
                of={found.papers.map((p) => {
                  const name = `${p.name ?? 'No name'} (${words(p.kind)})`
                  return (
                    <>
                      {name}, added {day(p.addedAt)} by {p.addedBy}:{' '}
                      {p.file ? (
                        <a href={`/api/student-documents/file/${encodeURIComponent(p.file)}?staff=1`} target="_blank" rel="noreferrer" aria-label={`Open: ${name}, in a new tab`}>
                          Open
                        </a>
                      ) : (
                        `cannot be opened (virus check: ${p.check})`
                      )}
                    </>
                  )
                })}
              />
            </>
          )}
          {found.caseRecords.length > 0 && (
            <>
              <h3>Short records of applications from a deleted account</h3>
              <p>They cannot be deleted here: each stays {UNTIL}.</p>
              <List of={found.caseRecords.map((c) => `Application ${c.id}, sent ${day(c.sentAt)}, closed ${day(c.closedAt)}, outcome: ${c.outcome ?? 'none'}`)} />
            </>
          )}
          {found.companyInvites > 0 && (
            <p>{found.companyInvites} invitation(s) to a company, not used. They are deleted automatically a week after their link ends, or sooner by Sales or an Admin on the page of the company.</p>
          )}
          {leads > 0 && (
            <>
              <h3>Quote requests and sign-ups</h3>
              <p>
                {found.quoteRequests.length} quote request(s) and {found.signups.length} sign-up(s).
              </p>
              <List
                of={[
                  ...found.quoteRequests.map((r) => `Quote request ${r.id}, ${r.status}, received ${day(r.createdAt)}${r.stays ? ', became a company: stays with it' : ''}`),
                  ...found.signups.map((r) => `Sign-up ${r.id}, list ${r.pillar}, ${r.confirmed ? 'confirmed' : 'not confirmed'}, received ${day(r.createdAt)}`),
                ]}
              />
              <p>
                <button type="button" disabled={busy} onClick={() => ask('leads')}>
                  {onlyLeads ? 'Delete everything held' : 'Delete only the quote requests and sign-ups'}
                </button>
              </p>
              {asking === 'leads' && (
                <div role="alertdialog" aria-labelledby="privacy-sure">
                  <p id="privacy-sure">
                    This permanently deletes {found.quoteRequests.filter((r) => !r.stays).length} quote request(s) and {found.signups.length} sign-up(s) for {found.email}. It cannot be undone.
                  </p>
                  <button type="button" disabled={busy} onClick={eraseLeads}>
                    Yes, delete them
                  </button>{' '}
                  <button type="button" disabled={busy} onClick={() => ask(null)}>
                    No, keep them
                  </button>
                </div>
              )}
            </>
          )}
          {account && (
            <>
              <h3>Delete the account</h3>
              <WhatHappens found={found} />
              {asking === 'account' ? (
                <form onSubmit={eraseAccount}>
                  <p>
                    <label htmlFor="privacy-again">This cannot be undone. Type {found.email} again to delete the account</label>
                    <br />
                    <input id="privacy-again" name="again" type="email" required autoComplete="off" value={typedAgain} disabled={busy} onChange={(e) => setTypedAgain(e.target.value)} />
                  </p>
                  <button type="submit" disabled={busy || !typedAgain}>
                    Yes, delete the account
                  </button>{' '}
                  <button type="button" disabled={busy} onClick={() => ask(null)}>
                    No, keep it
                  </button>
                </form>
              ) : (
                <p>
                  <button type="button" disabled={busy} onClick={() => ask('account')}>
                    Delete the account
                  </button>
                </p>
              )}
            </>
          )}
        </section>
      )}
    </>
  )
}
