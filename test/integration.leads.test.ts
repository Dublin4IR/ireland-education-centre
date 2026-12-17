import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, fakeMail, newEmail, settle, waiting } from './accounts.helpers'
import { form, ip, q, quoteBody, quotesOf, signupBody, signupsOf, tokenOf } from './leads.helpers'
import { payloadInstance } from './helpers'

vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // so each call can come from its own address and meets no shared form limit
  await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 'Leadership' }, { label: 'Data skills' }] } })
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [] } })
  await payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
  vi.stubEnv('SALES_ALERT_EMAIL', 'sales@test.invalid')
})

const submit = (body: unknown, address = ip()) => api('POST', '/quote-requests/submit', body, { ip: address })
const subscribe = (body: unknown, address = ip()) => api('POST', '/signups/subscribe', body, { ip: address })

describe('corporate quote form', () => {
  it('saves the request as new, for pillar 4, tidied, and tells Sales without a single personal detail', async () => {
    const body = quoteBody({ email: ' Sam@Test.INVALID ', topic: 'Leadership', topicOther: undefined, companyName: ' Example Ltd ' })
    const res = await submit(body)
    expect([res.status, res.json]).toEqual([200, { message: 'We got your request.' }])
    const [row] = await quotesOf(payload, 'sam@test.invalid')
    expect(row).toMatchObject({ company_name: 'Example Ltd', contact_name: 'Sam Example', topic: 'Leadership', topic_other: null, status: 'new', pillar: '4', acted_on: null })
    expect(Number(row.team_size)).toBe(20)
    await settle()
    expect(mail).toHaveLength(1)
    expect(mail[0].to).toBe('sales@test.invalid')
    expect(mail[0].html).toContain('/admin/collections/quote-requests')
    for (const secret of ['Example Ltd', 'Sam', 'test.invalid', 'quote.', 'Leadership', 'We would like']) expect(JSON.stringify(mail[0]).replace('sales@test.invalid', '')).not.toContain(secret)
    await q(payload, 'DELETE FROM quote_requests WHERE email = $1', ['sam@test.invalid'])
  })

  it('is still saved when no Sales address is set, and says so in the log only', async () => {
    vi.stubEnv('SALES_ALERT_EMAIL', '')
    const body = quoteBody()
    expect((await submit(body)).status).toBe(200)
    await settle()
    expect(mail).toEqual([])
    expect(await quotesOf(payload, body.email)).toHaveLength(1)
  })

  it('takes a topic from the staff list, or "Other" with a text, and refuses the rest', async () => {
    const ok = quoteBody({ topic: 'Data skills', topicOther: undefined })
    expect((await submit(ok)).status).toBe(200)
    expect((await submit(quoteBody({ topic: 'Not on the list', topicOther: undefined }))).status).toBe(400)
    const noText = await submit(quoteBody({ topic: 'Other', topicOther: '' }))
    expect([noText.status, JSON.stringify(noText.json)]).toEqual([400, expect.stringContaining('topicOther')])
    const other = quoteBody({ topic: 'Other', topicOther: 'Fire safety' })
    expect((await submit(other)).status).toBe(200)
    expect((await quotesOf(payload, other.email))[0]).toMatchObject({ topic: 'Other', topic_other: 'Fire safety' })
  })

  it('tidies the spaces in a topic when staff save it, and then the form accepts exactly what the page offers', async () => {
    try {
      await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: ' Leadership ' }, { label: 'Data   skills' }, { label: 'Tab\tsplit' }] } })
      const { trainingTopics } = await payload.findGlobal({ slug: 'site-settings' })
      expect(trainingTopics?.map((t) => t.label)).toEqual(['Leadership', 'Data skills', 'Tab split'])
      for (const topic of ['Leadership', 'Data skills', 'Tab split']) {
        expect((await submit(quoteBody({ topic, topicOther: undefined }))).status, topic).toBe(200)
      }
      // After tidying, two labels that differ only in spaces are the same label.
      await expect(payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 'Data skills' }, { label: ' Data  skills ' }] } })).rejects.toThrow()
    } finally {
      await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 'Leadership' }, { label: 'Data skills' }] } })
    }
  })

  it('with an empty list only "Other" works', async () => {
    await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [] } })
    try {
      expect((await submit(quoteBody({ topic: 'Leadership', topicOther: undefined }))).status).toBe(400)
      expect((await submit(quoteBody())).status).toBe(200)
    } finally {
      await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 'Leadership' }, { label: 'Data skills' }] } })
    }
  })

  it('lists every wrong field, saves nothing, and sends nothing', async () => {
    const body = quoteBody({ companyName: '', email: 'nope', teamSize: 0 })
    const res = await submit(body)
    expect(res.status).toBe(400)
    expect(res.json.errors[0].data.errors.map((e: { path: string }) => e.path).sort()).toEqual(['companyName', 'email', 'teamSize'])
    await settle()
    expect([await quotesOf(payload, 'nope'), mail]).toEqual([[], []])
  })

  it('answers a form post with a redirect, and keeps what went wrong in the address, never what was typed', async () => {
    const body = quoteBody()
    const done = await form('/quote-requests/submit', { ...body, teamSize: '20' })
    expect([done.status, done.location]).toEqual([303, 'http://localhost:3000/corporate/quote?done=1'])
    expect(await quotesOf(payload, body.email)).toHaveLength(1)
    const wrong = await form('/quote-requests/submit', { ...body, email: 'secret-typed@', teamSize: 'x' })
    expect([wrong.status, wrong.location]).toEqual([303, 'http://localhost:3000/corporate/quote?error=email&error=teamSize'])
    expect(wrong.location).not.toContain('secret-typed')
  })

  it('the trap field: a bot is told all went well, and nothing is saved or sent', async () => {
    const body = quoteBody()
    const res = await submit({ ...body, website: 'http://spam.invalid' })
    expect([res.status, res.json]).toEqual([200, { message: 'We got your request.' }])
    const viaForm = await form('/quote-requests/submit', { ...quoteBody({ email: body.email }), teamSize: '5', website: 'x' })
    expect([viaForm.status, viaForm.location]).toEqual([303, 'http://localhost:3000/corporate/quote?done=1'])
    await settle()
    expect([await quotesOf(payload, body.email), mail]).toEqual([[], []])
  })

  it('stops after 5 requests an hour from one address, as JSON or as a form, and not for others', async () => {
    const address = ip()
    for (let i = 0; i < 5; i++) expect((await submit(quoteBody(), address)).status).toBe(200)
    const sixth = await submit(quoteBody(), address)
    expect([sixth.status, sixth.headers.get('retry-after')]).toEqual([429, '3600'])
    const viaForm = await form('/quote-requests/submit', { ...quoteBody(), teamSize: '2' }, address)
    expect([viaForm.status, viaForm.location]).toEqual([303, 'http://localhost:3000/corporate/quote?error=limit'])
    expect((await submit(quoteBody(), ip())).status).toBe(200)
    // Each form has its own count: a visitor who asked for a quote can still sign up.
    expect((await subscribe(signupBody(), address)).status).toBe(200)
  })

  it('counts a try that was wrong, too', async () => {
    const address = ip()
    for (let i = 0; i < 5; i++) expect((await submit({ ...quoteBody(), email: 'x' }, address)).status).toBe(400)
    expect((await submit(quoteBody(), address)).status).toBe(429)
  })

  it('takes only JSON or a form, nothing huge, and nothing that is not an object', async () => {
    const body = quoteBody()
    expect((await api('POST', '/quote-requests/submit', JSON.stringify(body), { headers: { 'content-type': 'text/plain' } })).status).toBe(415)
    expect((await api('POST', '/quote-requests/submit', '{}', { headers: { 'content-type': 'multipart/form-data; boundary=x' } })).status).toBe(415)
    for (const bad of ['[]', '{', 'null', '"text"', '5']) expect((await api('POST', '/quote-requests/submit', bad)).status, bad).toBe(400)
    expect((await submit({ ...body, message: 'x'.repeat(30_000) })).status).toBe(400)
    expect(await quotesOf(payload, body.email)).toEqual([])
  })

  it('hostile text in every field is kept as plain words or refused, never an error, never run', async () => {
    const attacks = ['<script>alert(1)</script>', `'; DROP TABLE quote_requests; --`, '${process.exit(1)}', '{{7*7}}', '../../etc/passwd', '%00', '\u202e', 'a\u0000b', 'a\r\nBcc: evil@test.invalid', '😀'.repeat(300)]
    for (const attack of attacks) {
      for (const field of ['companyName', 'contactName', 'topicOther', 'message']) {
        const body = quoteBody({ [field]: attack })
        const res = await submit(body)
        expect([200, 400], `${field}: ${JSON.stringify(attack)}`).toContain(res.status)
        const rows = await quotesOf(payload, body.email)
        if (res.status === 200) expect(rows[0][field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)]).toBe(attack.replace(/\r\n/g, '\n').trim())
        else expect(rows).toEqual([])
      }
    }
    expect((await q(payload, `SELECT count(*)::int AS n FROM quote_requests`))[0].n).toBeGreaterThan(0) // the table is still there
  })

  it('refuses an email address that could carry a header or a second recipient, and sends no mail', async () => {
    for (const email of ['a@test.invalid\r\nBcc: evil@test.invalid', 'a@test.invalid\nSubject: x', 'a@test.invalid,evil@test.invalid', '<a@test.invalid>']) {
      expect((await submit(quoteBody({ email }))).status, JSON.stringify(email)).toBe(400)
      expect((await subscribe(signupBody({ email }))).status, JSON.stringify(email)).toBe(400)
      expect((await form('/signups/subscribe', { email, pillar: '5', isAdult: 'on' })).location).toBe('http://localhost:3000/notify/5?error=email')
    }
    await settle()
    expect(mail).toEqual([])
  })

  it('ignores columns the form does not offer', async () => {
    const body = quoteBody()
    await submit({ ...body, status: 'won', pillar: '2', actedOn: '2020-01-01T00:00:00Z', id: crypto.randomUUID(), createdAt: '2000-01-01T00:00:00Z' })
    const [row] = await quotesOf(payload, body.email)
    expect(row).toMatchObject({ status: 'new', pillar: '4', acted_on: null })
    expect(new Date(row.created_at).getFullYear()).toBeGreaterThan(2025)
  })
})

describe('notify-me', () => {
  const tokens = (to: string) => ({
    confirm: tokenOf(mail.findLast((m) => m.to === to)?.html ?? '', 'confirm'),
    leave: tokenOf(mail.findLast((m) => m.to === to)?.html ?? '', 'unsubscribe'),
  })

  it('stores the sign-up unconfirmed and separate from marketing, sends the links, keeps only a hash of the secret', async () => {
    const id = crypto.randomUUID() // the hourly limit per address remembers earlier runs
    const body = signupBody({ email: `Mixed-${id}@Test.Invalid`, pillar: 2 })
    const res = await subscribe(body)
    expect(res.status).toBe(200)
    expect(await signupsOf(payload, body.email)).toEqual([]) // the work comes after the answer
    await settle()
    const [row] = await signupsOf(payload, body.email)
    expect(row).toMatchObject({ pillar: '2', is_adult: true, marketing_consent: false, confirmed_at: null })
    expect(mail).toHaveLength(1)
    const { confirm, leave } = tokens(body.email.toLowerCase())
    expect(confirm).toMatch(/^[0-9a-f]{64}$/)
    expect(leave).toBe(confirm) // one secret, two links
    expect(JSON.stringify(row)).not.toContain(confirm)
    expect(row.unsubscribe_token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(mail[0].html).not.toMatch(/Mixed|marketing/i)
  })

  it('records the separate marketing box when it is ticked, and the 18+ tick is required', async () => {
    const ticked = signupBody({ marketingConsent: true })
    expect((await subscribe(ticked)).status).toBe(200)
    for (const isAdult of [false, undefined, 'true', 0]) {
      expect((await subscribe({ ...signupBody(), isAdult })).status, String(isAdult)).toBe(400)
    }
    await settle()
    expect((await signupsOf(payload, ticked.email))[0].marketing_consent).toBe(true)
  })

  it('refuses lists that do not exist', async () => {
    for (const pillar of ['1', '4', '9', '', null, ['2'], { a: 1 }]) expect((await subscribe(signupBody({ pillar }))).status, JSON.stringify(pillar)).toBe(400)
    // A form post for a list that does not exist cannot be sent back to a page, so it gets the JSON answer.
    expect((await form('/signups/subscribe', { email: newEmail(), pillar: '4', isAdult: 'on' })).status).toBe(400)
  })

  it('gives the same answer for a new address, an unconfirmed one and a confirmed one, and changes a confirmed row not at all', async () => {
    const body = signupBody({ marketingConsent: false })
    const first = await subscribe(body)
    await settle()
    const { confirm } = tokens(body.email)
    const second = await subscribe({ ...body, marketingConsent: true })
    await settle()
    const stranger = tokens(body.email).confirm
    expect(stranger).not.toBe(confirm) // an unconfirmed row belongs to whoever asked last
    expect((await api('POST', '/signups/confirm', { token: confirm })).status).toBe(400) // the older link stopped working
    expect((await api('POST', '/signups/confirm', { token: stranger })).status).toBe(200)

    const before = (await signupsOf(payload, body.email))[0]
    mail.length = 0
    const third = await subscribe({ ...body, marketingConsent: false })
    await settle()
    expect([first.json, second.json, third.json]).toEqual([first.json, first.json, first.json])
    expect([first.status, second.status, third.status]).toEqual([200, 200, 200])
    expect(mail).toEqual([]) // nothing goes to a confirmed address
    const after = (await signupsOf(payload, body.email))[0]
    expect(after).toEqual(before) // marketing consent and the unsubscribe link are as the owner left them
    expect(after.marketing_consent).toBe(true)
    expect((await api('POST', '/signups/unsubscribe', { token: stranger })).status).toBe(200)
  })

  it('signing up again restarts the clock of an unconfirmed row, so the leads job does not delete a fresh sign-up', async () => {
    const body = signupBody()
    await subscribe(body)
    await settle()
    await q(payload, `UPDATE signups SET created_at = now() - interval '13 months' WHERE email = $1`, [body.email])
    await subscribe(body)
    await settle()
    const [row] = await signupsOf(payload, body.email)
    expect(Date.now() - new Date(row.created_at).getTime()).toBeLessThan(60_000)
    // A confirmed row keeps its own dates.
    await api('POST', '/signups/confirm', { token: tokens(body.email).confirm })
    await q(payload, `UPDATE signups SET created_at = now() - interval '13 months' WHERE email = $1`, [body.email])
    await subscribe(body)
    await settle()
    expect(Date.now() - new Date((await signupsOf(payload, body.email))[0].created_at).getTime()).toBeGreaterThan(300 * 86_400_000)
  })

  it('says in the email that confirming also agrees to marketing emails, but only when the box was ticked, and the answer is the same', async () => {
    const plain = signupBody({ marketingConsent: false })
    const ticked = signupBody({ marketingConsent: true })
    const [a, b] = [await subscribe(plain), await subscribe(ticked)]
    await settle()
    expect(a.json).toEqual(b.json)
    const text = (to: string) => mail.findLast((m) => m.to === to)!.html
    expect(text(ticked.email)).toMatch(/also agree to receive news and offers|agrees to marketing emails/i)
    expect(text(plain.email)).not.toMatch(/news and offers|marketing/i)
    // A stranger sends the owner's address again with the box ticked: the owner is told before confirming.
    mail.length = 0
    await subscribe({ ...plain, marketingConsent: true })
    await settle()
    expect(text(plain.email)).toMatch(/news and offers|marketing/i)
    expect((await signupsOf(payload, plain.email))[0].marketing_consent).toBe(true)
  })

  it('the email says what is true: the address is already kept, nothing is sent until it is confirmed, and it goes if never confirmed', async () => {
    const body = signupBody()
    await subscribe(body)
    await settle()
    const { html } = mail.findLast((m) => m.to === body.email)!
    expect(html).not.toMatch(/nothing happens/i)
    expect(html).toMatch(/keep(ing)? your email address/i)
    expect(html).toMatch(/until you confirm/i)
    expect(html).toMatch(/delete/i)
  })

  it('answers a form post with a redirect to its own list', async () => {
    const email = newEmail()
    const done = await form('/signups/subscribe', { email, pillar: '3', isAdult: 'on', marketingConsent: 'on' })
    expect([done.status, done.location]).toEqual([303, 'http://localhost:3000/notify/3?done=1'])
    await settle()
    expect((await signupsOf(payload, email))[0]).toMatchObject({ pillar: '3', marketing_consent: true })
    const bad = await form('/signups/subscribe', { email, pillar: '3' })
    expect([bad.status, bad.location]).toEqual([303, 'http://localhost:3000/notify/3?error=isAdult'])
  })

  it('confirming sets the date once, and the same link works again', async () => {
    const body = signupBody()
    await subscribe(body)
    await settle()
    const { confirm } = tokens(body.email)
    expect((await api('POST', '/signups/confirm', { token: confirm })).json).toEqual({ message: 'Your email address is confirmed.' })
    const first = (await signupsOf(payload, body.email))[0].confirmed_at
    expect(first).not.toBeNull()
    expect((await api('POST', '/signups/confirm', { token: confirm })).status).toBe(200)
    expect((await signupsOf(payload, body.email))[0].confirmed_at).toEqual(first)
  })

  it('unsubscribing deletes the row; a wrong, used or missing token does nothing and answers alike', async () => {
    const body = signupBody()
    const other = signupBody()
    await subscribe(body)
    await subscribe(other)
    await settle()
    const { leave } = tokens(body.email)
    const wrong = [{ token: 'f'.repeat(64) }, { token: leave.toUpperCase() }, { token: `${leave}x` }, { token: leave.slice(1) }, { token: '' }, { token: 5 }, { token: [leave] }, {}, { token: null }, { token: "' OR '1'='1" }]
    const answers = []
    for (const bad of wrong) {
      const res = await api('POST', '/signups/unsubscribe', bad)
      answers.push([res.status, res.json.errors[0].message])
    }
    expect(new Set(answers.map((a) => JSON.stringify(a)))).toEqual(new Set([JSON.stringify([400, 'This link does not work any more.'])]))
    expect(await signupsOf(payload, body.email)).toHaveLength(1)
    expect((await api('POST', '/signups/unsubscribe', { token: leave })).json).toEqual({ message: 'You are off the list and your email address is deleted.' })
    expect(await signupsOf(payload, body.email)).toEqual([])
    expect((await api('POST', '/signups/unsubscribe', { token: leave })).status).toBe(400) // used
    expect((await api('POST', '/signups/confirm', { token: leave })).status).toBe(400) // and no longer a confirm link
    expect(await signupsOf(payload, other.email)).toHaveLength(1)
    // Signing up again is a fresh row.
    await subscribe(body)
    await settle()
    expect((await signupsOf(payload, body.email))[0].confirmed_at).toBeNull()
  })

  it('the pages behind the email links: a form post confirms or leaves, and goes back to the page', async () => {
    const body = signupBody()
    await subscribe(body)
    await settle()
    const { confirm } = tokens(body.email)
    const ok = await form('/signups/confirm', { token: confirm })
    expect([ok.status, ok.location]).toEqual([303, 'http://localhost:3000/notify/confirm?done=1'])
    const bad = await form('/signups/unsubscribe', { token: 'a'.repeat(64) })
    expect([bad.status, bad.location]).toEqual([303, 'http://localhost:3000/notify/unsubscribe?error=1'])
    expect(bad.location).not.toContain('aaaa')
    const left = await form('/signups/unsubscribe', { token: confirm })
    expect(left.location).toBe('http://localhost:3000/notify/unsubscribe?done=1')
    expect(await signupsOf(payload, body.email)).toEqual([])
  })

  it('opening a link by GET changes nothing', async () => {
    const body = signupBody()
    await subscribe(body)
    await settle()
    const { confirm } = tokens(body.email)
    for (const path of ['/signups/unsubscribe', '/signups/confirm', `/signups/unsubscribe?token=${confirm}`]) {
      expect((await api('GET', path)).status, path).toBeGreaterThanOrEqual(400)
    }
    expect((await signupsOf(payload, body.email))[0].confirmed_at).toBeNull()
  })

  it('the trap field: nothing is saved or sent, and the answer is the same', async () => {
    const body = signupBody()
    const real = await subscribe(signupBody())
    const trapped = await subscribe({ ...body, website: 'http://spam.invalid' })
    expect(trapped.json).toEqual(real.json)
    await settle()
    expect(await signupsOf(payload, body.email)).toEqual([])
    expect(mail.map((m) => m.to)).not.toContain(body.email)
  })

  it('stops after 10 sign-ups an hour from one address; the answer then is 429', async () => {
    const address = ip()
    for (let i = 0; i < 10; i++) expect((await subscribe(signupBody(), address)).status).toBe(200)
    expect((await subscribe(signupBody(), address)).status).toBe(429)
    const viaForm = await form('/signups/subscribe', { email: newEmail(), pillar: '2', isAdult: 'on' }, address)
    expect(viaForm.location).toBe('http://localhost:3000/notify/2?error=limit')
  })

  it('sends one address at most 3 emails an hour, from whatever visitors, and the answer never says so', async () => {
    const email = newEmail()
    const answers = []
    for (let i = 0; i < 5; i++) {
      answers.push((await subscribe({ email, pillar: '5', isAdult: true })).json)
      await settle()
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1)
    expect(mail.filter((m) => m.to === email)).toHaveLength(3)
  })

  it('with a failing mail service the answer is still the same', async () => {
    payload.sendEmail = async () => {
      throw new Error('down')
    }
    const res = await subscribe(signupBody())
    expect(res.status).toBe(200)
    await settle()
    fakeMail(payload)
  })

  it('takes only JSON or a form', async () => {
    expect((await api('POST', '/signups/subscribe', '{}', { headers: { 'content-type': 'text/plain' } })).status).toBe(415)
    for (const bad of ['[]', '{', 'null']) expect((await api('POST', '/signups/subscribe', bad)).status, bad).toBe(400)
    for (const path of ['/signups/confirm', '/signups/unsubscribe']) {
      expect((await api('POST', path, '{}', { headers: { 'content-type': 'text/plain' } })).status).toBe(415)
      for (const bad of ['[]', '{', 'null']) expect((await api('POST', path, bad)).status, `${path} ${bad}`).toBe(400)
    }
  })
})
