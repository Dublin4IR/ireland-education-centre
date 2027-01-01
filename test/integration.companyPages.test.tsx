import type { Payload } from 'payload'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { ask, htmlOf, openWindow } from './accountPages.helpers'
import { fakeMail, newAccount, newEmail, PASSWORD, settle, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { accept, linkFor, newCompany, q, waitingInvite } from './companies.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'
import { enter } from './typedText.helpers'

// The company's pages (C1 to C6, C8 of fix round 5): the real pages in a fake browser, against the real endpoints.

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let sales: Awaited<ReturnType<typeof staffBrowser>>
let w: Awaited<ReturnType<typeof openWindow>>
beforeAll(async () => {
  vi.stubEnv('VERCEL', '1')
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  sales = await staffBrowser(payload, 'sales')
})
afterAll(async () => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  await payload.destroy()
})
beforeEach(async () => {
  mail.length = waiting.length = 0
  vi.unstubAllGlobals()
  w = await openWindow()
})
// The forms' module remembers whose page it is: unmounted, or the next test's person is "somebody else".
afterEach(() => w.showPart(new Browser(), null))

const company = (name?: string) => newCompany(payload, mail, sales, { companyName: name })
const asked: string[] = []
const hearQuestions = () => {
  asked.length = 0
  Object.assign(w.window, { confirm: (question: string) => (asked.push(question), true) })
}
const type = (selector: string, value: string, at = 0) => enter(w.window, w.$<HTMLInputElement>(selector, at), value)
const said = (words: string) => vi.waitFor(() => expect(w.text()).toContain(words))
const members = (id: string) => `/account/company/members?company=${id}`
const endLogin = (account: string) => q(payload, 'DELETE FROM accounts_sessions WHERE _parent_id = $1', [account])

describe('C1: joining asks everybody new for a password', () => {
  it('the box is required, and nothing calls it optional or points to "Forgot your password?"', async () => {
    const co = await company()
    const { email } = await waitingInvite(payload, co.admin, co.company)
    await w.open(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)
    expect(w.$<HTMLInputElement>('input[name=password]').required).toBe(true)
    expect(w.text()).not.toMatch(/optional|Forgot your password/)
    expect(await htmlOf(co.admin, '/account/company/settings')).not.toContain('without choosing one')
  })
})

describe('C2: an invite to a student address', () => {
  it('says so at once and shows no button', async () => {
    const co = await company()
    const { email } = await newAccount(payload)
    expect((await co.admin.send('POST', '/company-members/invite', { company: co.company, email, role: 'member' })).status).toBe(200)
    await settle()
    const html = await htmlOf(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)
    expect(html).toContain('has a student account')
    expect(html).toContain('another address')
    expect(html).not.toContain('<button')
    expect(html).not.toContain('has an account already')
  })
})

describe('C3: "You joined" after signing in', () => {
  it('an existing company account is sent to sign in with the company in "next", and the page says it only when true', async () => {
    const co = await company('Joined Again Ltd')
    const other = await company('Elsewhere Ltd')
    expect((await co.admin.send('POST', '/company-members/invite', { company: co.company, email: other.member.email, role: 'member' })).status).toBe(200)
    await settle()
    await w.open(new Browser(), `/account/company/accept?token=${linkFor(mail, other.member.email)}`)
    w.button('Accept the invite').click()
    await vi.waitFor(() => expect(w.assign).toHaveBeenCalledWith(`/account/sign-in?next=${encodeURIComponent(`/account/company?joined=${co.company}`)}`))
    expect(await htmlOf(other.member, `/account/company?joined=${co.company}`)).toContain('You joined Joined Again Ltd.')
    for (const who of [other.admin, co.admin]) expect(await htmlOf(who, `/account/company?joined=${who === co.admin ? other.company : co.company}`)).not.toContain('You joined')
    expect(await htmlOf(other.member, '/account/company?joined=x')).not.toContain('You joined')
  })
})

describe('C4: the own row', () => {
  const second = async (name?: string) => {
    const co = await company(name)
    expect((await co.admin.send('POST', '/company-members/set-role', { member: co.memberRow, role: 'company_admin' })).status).toBe(200)
    return co
  }

  it('giving up the admin role asks about "you", then leads to the company page, which says what happened', async () => {
    const co = await second('Two Admins Ltd')
    await w.open(co.admin, members(co.company))
    hearQuestions()
    w.button(`Stop being a company admin: ${co.admin.email}`).click()
    const to = `/account/company?member=${co.company}`
    await vi.waitFor(() => expect(w.assign).toHaveBeenCalledWith(to))
    expect(asked).toEqual([expect.stringMatching(/^Stop being a company admin.*You /)])
    expect(await htmlOf(co.admin, to)).toContain('You are now a member of Two Admins Ltd')
    expect(await htmlOf(co.member, to)).not.toContain('You are now a member')
  })

  it('leaving asks about "you", then leads to the company page, which says so', async () => {
    const gone = 'You are not in this company now. Your account stays.'
    const co = await second()
    await w.open(co.admin, members(co.company))
    hearQuestions()
    w.button(`Leave this company: ${co.admin.email}`).click()
    const to = `/account/company?left=${co.company}`
    await vi.waitFor(() => expect(w.assign).toHaveBeenCalledWith(to))
    expect(asked).toEqual([expect.stringMatching(/^Leave this company\?.*you /)])
    expect(await htmlOf(co.admin, to)).toContain(gone)
    expect(await htmlOf(co.member, to)).not.toContain(gone) // still in it
    // Anybody can write such an address, so the words are true for whoever never was in it.
    const other = await htmlOf(co.member, `/account/company?left=${crypto.randomUUID()}`)
    expect(other).toContain(gone)
    expect(other).not.toMatch(/You left/)
  })

  it('the only admin is refused in the server words and stays on the page', async () => {
    const co = await company()
    await w.open(co.admin, members(co.company))
    w.button(`Leave this company: ${co.admin.email}`).click()
    await said('A company needs at least one company admin.')
    expect(w.assign).not.toHaveBeenCalled()
  })
})

describe("the server's words after invite, send again, role and remove", () => {
  it('are on the page', async () => {
    const co = await company()
    const { email } = await waitingInvite(payload, co.admin, co.company)
    await w.open(co.admin, members(co.company))
    const fresh = newEmail()
    type('input[name=email]', fresh)
    w.button('Send the invite').click()
    await said(`The invite was sent to ${fresh}. The link works for 7 days.`)
    w.button(`Send a new link: ${email}`).click()
    await said(`The invite was sent to ${email}. The link works for 7 days. The old link no longer works.`)
    w.button(`Change role: ${co.member.email}`).click()
    await said('The role is changed.')
    w.button(`Remove: ${co.member.email}`).click()
    await said('Removed from the company.')
  })

  it('a refusal leaves no earlier success on the page', async () => {
    const co = await company()
    const { email } = await waitingInvite(payload, co.admin, co.company)
    await w.open(co.admin, members(co.company))
    const refused = async () => {
      type('input[name=email]', co.member.email)
      w.button('Send the invite').click()
      await said('This person is in the company already.')
      expect(w.text()).not.toMatch(/The invite was sent|The role is changed/)
    }
    type('input[name=email]', newEmail())
    w.button('Send the invite').click()
    await said('The invite was sent')
    await refused()
    w.button(`Send a new link: ${email}`).click()
    await said('The old link no longer works.')
    await refused()
    w.button(`Change role: ${co.member.email}`).click()
    await said('The role is changed.')
    await refused()
  })

  it('an invite whose email failed says so instead of "waiting", to the company admin; a member sees no list', async () => {
    const co = await company()
    const { row, email } = await waitingInvite(payload, co.admin, co.company)
    await q(payload, `UPDATE company_members SET invite_failed_at = '2027-01-01T12:00:00Z' WHERE id = $1`, [row])
    await w.open(co.admin, members(co.company))
    expect(w.text()).toContain('The invite email may not have arrived (1 January). If the address is right, send a new link. If not, remove this invite and invite the right address.')
    expect(w.text()).not.toMatch(/Invite waiting|Invite expired/)
    w.button(`Send a new link: ${email}`).click()
    await said('The old link no longer works.')
    expect(await htmlOf(co.admin, members(co.company))).toMatch(/Invite waiting/)
    await expect(htmlOf(co.member, members(co.company))).rejects.toThrow()
  })
})

describe('C5: the only admin deletes the account', () => {
  it('the last question names each company that is then without an admin, and no other', async () => {
    const co = await company('Lonely Ltd')
    const two = await company('Pair Ltd')
    expect((await two.admin.send('POST', '/company-members/invite', { company: two.company, email: co.admin.email, role: 'company_admin' })).status).toBe(200)
    await settle()
    expect((await new Browser().send('POST', '/company-members/accept', { token: linkFor(mail, co.admin.email) })).status).toBe(200)
    const question = async (who: Browser) => {
      await w.open(who, '/account/company/settings')
      hearQuestions()
      type('input[name=currentPassword]', PASSWORD, 3) // email, password, download, delete
      Object.assign(w.window, { confirm: (text: string) => (asked.push(text), false) })
      w.button('Delete my account').click()
      await vi.waitFor(() => expect(asked).toHaveLength(1))
      return asked[0]
    }
    const lonely = await question(co.admin)
    expect(lonely).toContain('only company admin of: Lonely Ltd.')
    expect(lonely).not.toContain('Pair Ltd')
    expect(await question(two.admin)).not.toContain('only company admin')
  })
})

describe('C6: the login ended', () => {
  it('the people page keeps what was typed and links to the sign-in; with nothing typed it goes there', async () => {
    const co = await company()
    const path = members(co.company)
    await w.open(co.admin, path)
    await endLogin(co.admin.id)
    type('input[name=email]', 'typed@test.invalid')
    w.button('Send the invite').click()
    await said('Your login has ended')
    expect(w.$<HTMLInputElement>('input[name=email]').value).toBe('typed@test.invalid')
    expect(w.$('a[target=_blank]').getAttribute('href')).toBe(`/account/sign-in?next=${encodeURIComponent(path)}`)
    expect(w.assign).not.toHaveBeenCalled()
    w.button(`Remove: ${co.member.email}`).click()
    await vi.waitFor(() => expect(w.assign).toHaveBeenCalledWith(`/account/sign-in?next=${encodeURIComponent(path)}`))
  })

  it('the settings page does the same', async () => {
    const co = await company()
    await w.open(co.admin, '/account/company/settings')
    await endLogin(co.admin.id)
    type('input[name=email]', 'typed@test.invalid')
    type('input[name=currentPassword]', PASSWORD)
    w.button('Change email address').click()
    await said('Your login has ended')
    expect(w.$<HTMLInputElement>('input[name=email]').value).toBe('typed@test.invalid')
  })

  it('the join page works without a login', async () => {
    const co = await company()
    const { email } = await waitingInvite(payload, co.admin, co.company)
    await w.open(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)
    type('input[name=name]', 'New Person')
    type('input[name=password]', PASSWORD)
    w.button('Accept the invite').click()
    const to = `/account/company?joined=${co.company}`
    await vi.waitFor(() => expect(w.assign).toHaveBeenCalledWith(to))
  })
})

describe('W1: the role was taken away, the login is there', () => {
  const demoted = async () => {
    const co = await company()
    expect((await co.admin.send('POST', '/company-members/set-role', { member: co.memberRow, role: 'company_admin' })).status).toBe(200)
    await w.open(co.admin, members(co.company))
    expect((await co.member.send('POST', '/company-members/set-role', { member: co.adminRow, role: 'member' })).status).toBe(200)
    return co
  }

  it('with typed text: the server says why, the text stays, and nobody is sent to sign in', async () => {
    await demoted()
    type('input[name=email]', 'typed@test.invalid')
    w.button('Send the invite').click()
    await said('Only a company admin can do this.')
    expect(w.text()).not.toContain('Your login has ended')
    expect(w.$<HTMLInputElement>('input[name=email]').value).toBe('typed@test.invalid')
    expect(w.assign).not.toHaveBeenCalled()
  })

  it('with nothing typed: the same words, on the same page', async () => {
    const co = await demoted()
    w.button(`Remove: ${co.member.email}`).click()
    await said('Only a company admin can do this.')
    expect(w.assign).not.toHaveBeenCalled()
  })
})

describe('W3: the link ends while its page is open', () => {
  it('the form says so and offers to sign in; an error of a field does not', async () => {
    const co = await company()
    const { email, row } = await waitingInvite(payload, co.admin, co.company)
    await w.open(new Browser(), `/account/company/accept?token=${linkFor(mail, email)}`)
    const press = (password: string) => {
      type('input[name=name]', 'New Person')
      type('input[name=password]', password)
      w.button('Accept the invite').click()
    }
    w.answerWith(async () => Response.json({ errors: [{ message: 'x', data: { errors: [{ path: 'password', message: 'Choose another one.' }] } }] }, { status: 400 }))
    press(PASSWORD)
    await said('Choose another one.')
    expect(w.window.document.querySelector('form a')).toBeNull()
    await co.admin.send('POST', '/company-members/remove', { member: row })
    press(PASSWORD)
    await said('If you have joined already, sign in.')
    expect([w.$('form a').getAttribute('href'), w.$('form a').textContent]).toEqual(['/account/sign-in', 'Sign in'])
  })
})

describe('W7: removing somebody who never joined', () => {
  it('asks about the invite, not about an account; for somebody who joined the question stays', async () => {
    const co = await company()
    const { email } = await waitingInvite(payload, co.admin, co.company)
    await w.open(co.admin, members(co.company))
    hearQuestions()
    w.button(`Remove: ${email}`).click()
    await said('Removed from the company.')
    w.button(`Remove: ${co.member.email}`).click()
    await vi.waitFor(() => expect(asked).toHaveLength(2))
    expect(asked[0]).toBe(`Remove ${email} from this company? They have not joined yet, and the link in their invite stops working.`)
    expect(asked[1]).toContain('Their account stays')
  })
})

describe('W8: the page of the link for a new address', () => {
  it('has words for a student and for a company person, who has no profile', async () => {
    const html = await htmlOf(new Browser(), '/account/confirm-email-change?token=x')
    expect(html).toContain('Go to your account to ask for a new link')
    expect(html).not.toContain('profile<')
    const co = await company()
    expect((await ask(co.admin, '/account/profile')).redirect).toBe('/account/company')
    expect(await htmlOf(co.admin, '/account/company')).toContain('Your email address, your password, your data')
  })
})

describe('C8: settings', () => {
  it('has the email address form, and true words about what stays', async () => {
    const co = await company()
    await w.open(co.admin, '/account/company/settings')
    expect(w.text()).toContain('any quote requests and sign-ups for news made with this email address')
    expect(w.text()).toContain('are not deleted with your account')
    const fresh = newEmail()
    type('input[name=email]', fresh)
    type('input[name=currentPassword]', PASSWORD)
    w.button('Change email address').click()
    await said('an email is on its way to the new address')
    expect(await htmlOf(co.admin, '/account/company/settings')).toContain(`the link we sent to ${fresh}`)
  })

  it('the email form is for the signed-in person only', async () => {
    const co = await company()
    await expect(htmlOf(new Browser(), '/account/company/settings')).rejects.toThrow('/account/sign-in')
    expect((await new Browser().send('POST', '/accounts/change-email', { email: newEmail(), currentPassword: PASSWORD })).status).toBe(401)
    await accept(mail, (await waitingInvite(payload, co.admin, co.company)).email)
  })
})
