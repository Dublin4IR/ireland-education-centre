import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { htmlOf } from './accountPages.helpers'
import { fakeMail, settle, waiting } from './accounts.helpers'
import { staffBrowser } from './applications.helpers'
import { newCompany, newQuote, q } from './companies.helpers'
import { payloadInstance } from './helpers'
import { logOf } from './images.helpers'
import { companyText } from '../src/app/(frontend)/account/company/text'

// Fix round 6, lane 2: what the company page says after leaving (S1), and no company's name in the log (S2).

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)
vi.mock('next/server', async (original) => ({ ...(await original<object>()), after: (work: () => Promise<unknown>) => void waiting.push(work) }))
vi.mock('next/cache', () => ({ unstable_cache: (fn: unknown) => fn, revalidateTag: vi.fn() }))
vi.mock('next/navigation', async (original) => ({ ...(await original<object>()), useRouter: () => ({ refresh: () => undefined }) }))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
let sales: Awaited<ReturnType<typeof staffBrowser>>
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

it('after leaving the only company the page says that, and does not ask for a new invite', async () => {
  const { left, none } = companyText.home
  const co = await newCompany(payload, mail, sales)
  // A company keeps an admin, so a second one has to be there before the first can leave.
  expect((await co.admin.send('POST', '/company-members/set-role', { member: co.memberRow, role: 'company_admin' })).status).toBe(200)
  expect((await co.admin.send('POST', '/company-members/remove', { member: co.adminRow })).status).toBe(200)
  await settle()
  const after = await htmlOf(co.admin, `/account/company?left=${co.company}`)
  expect(after).toContain(left)
  expect(after).not.toContain(none)
  // Opened without `?left=`, as by somebody who never was in a company.
  expect(await htmlOf(co.admin, '/account/company')).toContain(none)
})

it("a refusal that names companies reaches Sales whole, and the server's log without the names", async () => {
  const name = `Zebrafinch "$&" ${'very long '.repeat(500)}"Quokka" Ltd`
  const insert = async (n: string) => (await q(payload, 'INSERT INTO companies (name, trusted, blocked) VALUES ($1, false, false) RETURNING id', [n]))[0].id as string
  const [first, second] = [await insert(name), await insert(name)]
  const quote = await newQuote(payload, { companyName: name })
  const answers: { status: number; body: { errors?: { message: string }[] } }[] = []
  const lines = await logOf(payload, async () => {
    // "We may have this company already: "…", "…"."
    answers.push(await sales.send('POST', '/company-members/invite-from-quote', { quote: quote.id }))
    await q(payload, 'UPDATE quote_requests SET company_id = $1 WHERE id = $2', [first, quote.id])
    // "Take it out of "…" first."
    answers.push(await sales.send('POST', '/company-members/link-quote', { quote: quote.id, company: second }))
  })
  for (const { status, body } of answers) {
    expect(status).toBe(409)
    expect(body.errors![0].message).toContain(name)
  }
  const log = lines.join('')
  expect(log).toContain('We may have this company already: ')
  expect(log).toContain('Take it out of ')
  expect(log).toContain('companies/endpoints') // the stack is still there
  expect(log).not.toMatch(/Zebrafinch|Quokka|very long/)
})
