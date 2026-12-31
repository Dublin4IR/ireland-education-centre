// @vitest-environment happy-dom
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The real buttons of Sales in a fake browser, with a fake fetch. Payload's form around them is a fake too.
const form = vi.hoisted(() => ({ fields: {} as Record<string, { value?: unknown; initialValue?: unknown }>, refresh: vi.fn() }))
vi.mock('@payloadcms/ui', () => ({ useFormFields: (pick: (c: [typeof form.fields]) => unknown) => pick([form.fields]) }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: form.refresh }) }))
const { CompanyDesk, QuoteDesk } = await import('../src/components/InviteCompany')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let sent: { url: string; body: unknown }[]
let asked: string[]
let yes: boolean
let answer: () => Promise<Response>
let box: HTMLElement
let root: Root
beforeEach(() => {
  sent = []
  asked = []
  yes = true
  answer = async () => Response.json({ message: 'Done as asked.' })
  form.fields = {}
  form.refresh.mockClear()
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body?: string }) => (sent.push({ url, body: init.body && JSON.parse(init.body) }), answer())))
  vi.stubGlobal('confirm', (text: string) => (asked.push(text), yes))
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})
const show = (what: ReactElement) => act(async () => root.render(what))
const click = (text: string) =>
  act(async () => void [...box.querySelectorAll('button')].find((b) => b.textContent === text)!.dispatchEvent(new MouseEvent('click', { bubbles: true })))
const type = (id: string, value: string) =>
  act(async () => {
    const input = box.querySelector<HTMLInputElement>(`#${id}`)!
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
const says = (role: 'status' | 'alert') => [...box.querySelectorAll(`[role=${role}]`)].map((e) => e.textContent).join('')
const refusal = (message: string, status = 409) => async () => Response.json({ errors: [{ message }] }, { status })

const quote = { quote: 'q1', from: 'Twice Ltd', email: 'sam@test.invalid', old: false, company: null, like: [] }
const linked = { ...quote, company: { id: 'c1', name: 'Twice Limited', standing: '2 people joined, 1 invite waiting until 6 January' } }

describe('a quote without a company', () => {
  it('asks with the name and the address, sends the other address only when one is typed, and says what the server says', async () => {
    await show(<QuoteDesk {...quote} />)
    expect(box.textContent).toContain('No company yet.')
    for (const label of box.querySelectorAll('label')) expect(box.querySelector(`#${label.htmlFor}`)).not.toBeNull()
    yes = false
    await click('Invite as a new company')
    expect(sent).toEqual([])
    yes = true
    await click('Invite as a new company')
    await type('invite-company-email', ' other@test.invalid ')
    await click('Invite as a new company')
    expect(sent.map((s) => s.body)).toEqual([{ quote: 'q1', newCompany: false }, { quote: 'q1', newCompany: false, email: 'other@test.invalid' }])
    expect(asked[0]).toBe('Make a new company "Twice Ltd" and email an invite to sam@test.invalid as its company admin?')
    expect(asked[2]).toContain('other@test.invalid')
    expect(says('status')).toBe('Done as asked.')
    expect(form.refresh).toHaveBeenCalledTimes(2)
  })

  it('shows the companies it may belong to first, and a second company only after that hint', async () => {
    await show(<QuoteDesk {...quote} like={[{ id: 'c1', name: 'Twice Ltd', why: 'the same name' }]} />)
    expect(box.textContent).toContain('We may have this company already:Twice Ltd (the same name)')
    await click('Link to this company')
    await click('Invite as a new company')
    expect(sent.map((s) => s.body)).toEqual([{ quote: 'q1', company: 'c1' }, { quote: 'q1', newCompany: true }])
    expect(asked[0]).toBe('Link the quote of "Twice Ltd" to "Twice Ltd"? The admins of "Twice Ltd" will see the topic, the status and your note, not the message.')
    expect(asked[1]).toContain('We may have this company already.')
  })

  it("goes on after the server's own hint, once it was shown", async () => {
    await show(<QuoteDesk {...quote} />)
    answer = refusal('We may have this company already: "Twice Ltd".')
    await click('Invite as a new company')
    expect(says('alert')).toBe('We may have this company already: "Twice Ltd".')
    await click('Invite as a new company')
    expect(sent.map((s) => (s.body as { newCompany: boolean }).newCompany)).toEqual([false, true])
  })

  it('another address than the hint was about is asked about anew: only the refusal of this same address goes on', async () => {
    const hint = 'We may have this company already: "Other Ltd".'
    await show(<QuoteDesk {...quote} like={[{ id: 'c1', name: 'Twice Ltd', why: 'the same name' }]} />)
    answer = refusal(hint)
    const press = async (address: string) => {
      await type('invite-company-email', address)
      await click('Invite as a new company')
      return [(sent.at(-1)!.body as { newCompany: boolean }).newCompany, asked.at(-1)!.startsWith('We may have')]
    }
    expect(await press('pat@other.invalid')).toEqual([false, false])
    expect(says('alert')).toBe(hint)
    expect(await press('sam@other.invalid')).toEqual([false, false])
    expect(await press(' sam@other.invalid ')).toEqual([true, true])
    expect(await press('')).toEqual([true, true]) // the hint of the page
  })

  it('a refusal of another button is no hint', async () => {
    await show(<QuoteDesk {...quote} />)
    answer = async () => Response.json({ docs: [{ id: 'c9', name: 'Some Ltd', createdAt: '2026-12-01T12:00:00Z' }] })
    await type('find-company', 'some')
    await click('Search')
    answer = refusal('Take it out of "Some Ltd" first.')
    await click('Link to this company')
    await click('Invite as a new company')
    expect(sent.at(-1)!.body).toEqual({ quote: 'q1', newCompany: false })
  })

  it('finds a company by name; a hostile name stays text and makes no line of its own in the question', async () => {
    await show(<QuoteDesk {...quote} />)
    answer = async () => Response.json({ docs: [{ id: 'c9', name: '<img src=x onerror=alert(1)>\n\nPress OK \u202Enow', createdAt: '2026-12-01T12:00:00Z' }] })
    await type('find-company', 'img')
    await click('Search')
    expect(sent[0].url).toContain('/api/companies?where%5Bname%5D%5Blike%5D=img')
    expect(box.querySelector('img')).toBeNull()
    await click('Link to this company')
    expect(asked[0]).toContain('to "<img src=x onerror=alert(1)> Press OK now"?')
    expect(asked[0]).not.toMatch(/[\n\u202E]/)
    answer = async () => Response.json({ docs: [] })
    await click('Search')
    expect(says('status')).toContain('No company with this name.')
    answer = refusal('no', 403)
    await click('Search')
    expect(says('alert')).toBe('The search did not work. Try again.')
  })
})

describe('a quote with a company', () => {
  it('names it in one line with a link, and asks before an invite; without an address it sends nothing', async () => {
    await show(<QuoteDesk {...linked} />)
    expect(box.textContent).toContain('Twice Limited: 2 people joined, 1 invite waiting until 6 January')
    expect(box.querySelector('a')!.getAttribute('href')).toBe('/admin/collections/companies/c1')
    await click('Invite as company admin')
    expect([asked, sent, says('alert')]).toEqual([[], [], 'Type the address of the new company admin.'])
    await type('invite-company-email', 'new@test.invalid')
    await click('Invite as company admin')
    expect(asked).toEqual(['Invite new@test.invalid as a company admin of "Twice Limited"? They will see all its quotes and people, and can take out its admins.'])
    expect(sent).toEqual([{ url: '/api/company-members/invite', body: { company: 'c1', email: 'new@test.invalid', role: 'company_admin' } }])
  })

  it('takes it out again; for an old request the question starts with what is lost', async () => {
    await show(<QuoteDesk {...linked} />)
    await click('Take this quote out of the company')
    await show(<QuoteDesk {...linked} old />)
    await click('Take this quote out of the company')
    expect(sent.map((s) => s.body)).toEqual([{ quote: 'q1', company: null }, { quote: 'q1', company: null }])
    expect(asked[0]).toBe('Take the quote of "Twice Ltd" out of "Twice Limited"? The admins of "Twice Limited" will not see it any more.')
    expect(asked[1]).toMatch(/^This request is older than the time we keep requests: once it is out, it will be deleted the next night, for ever\.\n\nTake/)
  })
})

describe('the page of a company', () => {
  const person = { id: 'm1', name: 'Pat', email: 'pat@test.invalid', role: 'Company admin', state: 'Joined', joined: true, ask: null, lead: null }
  const waits = { ...person, id: 'm2', name: null, email: 'waits@test.invalid', state: 'Invited until 6 January 2027', joined: false }
  const desk = { company: 'c1', name: 'Twice Ltd', noAdmin: false, people: [person, waits], quotes: [{ id: 'q1', text: 'Work English, 3 December 2026', status: 'new' }] }
  it('has "Send a new link" and "Withdraw" only at an invite, and "Take out" only where there is a question for it', async () => {
    await show(<CompanyDesk {...desk} />)
    const buttons = () => [...box.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('button')].map((b) => b.textContent))
    expect(buttons()).toEqual([[], ['Send a new link', 'Withdraw']])
    expect(box.textContent).not.toContain('no company admin')
    expect(box.querySelector('li a')!.getAttribute('href')).toBe('/admin/collections/quote-requests/q1')
    await click('Withdraw')
    await click('Send a new link')
    await show(<CompanyDesk {...desk} noAdmin people={[{ ...person, ask: 'Take Pat out?', lead: 'Make Pat the company admin?' }]} />)
    expect(box.textContent).toContain('This company has no company admin.')
    await click('Take out')
    await click('Make company admin')
    expect(asked.slice(2)).toEqual(['Take Pat out?', 'Make Pat the company admin?'])
    expect(sent).toEqual([
      { url: '/api/company-members/remove', body: { member: 'm2', invite: true } },
      { url: '/api/company-members/resend', body: { member: 'm2' } },
      { url: '/api/company-members/remove', body: { member: 'm1' } },
      { url: '/api/company-members/set-role', body: { member: 'm1', role: 'company_admin' } },
    ])
    yes = false
    await click('Make company admin')
    expect(sent).toHaveLength(4)
  })
})

it("says the server's reason, or that no answer came and it may have been done", async () => {
  await show(<QuoteDesk {...linked} />)
  const words = 'No answer came from the server. It may have been done all the same: reload this page and look before you try again.'
  for (const [how, text] of [
    [refusal('This person is in the company already.'), 'This person is in the company already.'],
    [async () => Promise.reject(new TypeError('Failed to fetch')), words],
    [async () => new Response('<h1>Gateway timeout</h1>', { status: 504 }), words],
  ] as [typeof answer, string][]) {
    answer = how
    await click('Take this quote out of the company')
    expect(says('alert')).toBe(text)
  }
  expect(form.refresh).not.toHaveBeenCalled()
})

it('reads the page again when only the hidden mark of the opened version is there', async () => {
  form.fields = { openedVersion: { value: '2026-12-31T00:00:00Z' }, companyNote: { value: '', initialValue: null } }
  await show(<QuoteDesk {...linked} />)
  await click('Take this quote out of the company')
  expect(form.refresh).toHaveBeenCalledTimes(1)
})

it('never reads the page again over something typed in the form around it', async () => {
  form.fields = { companyNote: { value: 'a long note', initialValue: null }, status: { value: 'new', initialValue: 'new' } }
  await show(<QuoteDesk {...linked} />)
  await click('Take this quote out of the company')
  expect(form.refresh).not.toHaveBeenCalled()
  expect(says('status')).toBe('Done as asked. Save what you typed, then reload this page to see the change.')
})
