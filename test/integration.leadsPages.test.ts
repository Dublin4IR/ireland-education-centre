import type { Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import ConfirmPage from '../src/app/(frontend)/(site)/notify/confirm/page'
import NotifyPage from '../src/app/(frontend)/(site)/notify/[pillar]/page'
import UnsubscribePage from '../src/app/(frontend)/(site)/notify/unsubscribe/page'
import QuotePage from '../src/app/(frontend)/(site)/corporate/quote/page'
import { api, fakeMail, settle, waiting } from './accounts.helpers'
import { payloadInstance } from './helpers'
import { signupBody, signupsOf, tokenOf } from './leads.helpers'

vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

type Query = Record<string, string | string[] | undefined>
let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1')
  await payload.updateGlobal({
    slug: 'site-settings',
    data: { trainingTopics: [{ label: 'Leadership' }, { label: '<b>Markup</b> & "quotes"' }], pillars: [{ pillar: '5', brandName: 'Digital <i>Example</i>' }] },
  })
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [], pillars: [] } })
  await payload.destroy()
})

const quote = async (query: Query = {}) => renderToStaticMarkup(await QuotePage({ searchParams: Promise.resolve(query) }))
const notify = async (pillar: string, query: Query = {}) => renderToStaticMarkup(await NotifyPage({ params: Promise.resolve({ pillar }), searchParams: Promise.resolve(query) }))
const form = (html: string) => {
  const tag = html.match(/<form[^>]*>/)?.[0] ?? ''
  return { method: tag.match(/method="([^"]*)"/)?.[1], action: tag.match(/action="([^"]*)"/)?.[1] }
}
const control = (html: string, name: string) => html.match(new RegExp(`<(?:input|select|textarea)[^>]*name="${name}"[^>]*>`))?.[0] ?? ''

describe('/corporate/quote', () => {
  it('is a plain form that posts to our endpoint, with a label for every field and no script', async () => {
    const html = await quote()
    expect(form(html)).toEqual({ method: 'post', action: '/api/quote-requests/submit' })
    expect(html).not.toContain('<script')
    for (const name of ['companyName', 'contactName', 'email', 'teamSize', 'topic', 'topicOther', 'message']) {
      expect(control(html, name), name).toContain(`id="${name}"`)
      expect(html, name).toContain(`<label for="${name}">`)
    }
    for (const name of ['companyName', 'contactName', 'email', 'teamSize', 'topic']) expect(control(html, name), name).toContain('required')
    expect(control(html, 'email')).toContain('type="email"')
    expect(html.match(/<h1>/g)).toHaveLength(1)
    expect(html).toContain('<button type="submit">')
  })

  it('stays the same plain form without JavaScript, to the letter', async () => {
    expect((await quote()).match(/<form[\s\S]*<\/form>/)![0]).toMatchInlineSnapshot(`"<form action="/api/quote-requests/submit" method="post"><p><label for="companyName">Company name</label><br/><input id="companyName" required="" maxLength="200" autoComplete="organization" name="companyName"/></p><p><label for="contactName">Your name</label><br/><input id="contactName" required="" maxLength="100" autoComplete="name" name="contactName"/></p><p><label for="email">Email address</label><br/><input id="email" type="email" required="" maxLength="254" autoComplete="email" name="email"/></p><p><label for="teamSize">Team size</label><br/><input id="teamSize" type="number" required="" min="1" max="100000" step="1" inputMode="numeric" name="teamSize"/></p><p><label for="topic">Training topic</label><br/><select id="topic" name="topic" required=""><option value="" disabled="" selected="">Choose a topic</option><option value="Leadership">Leadership</option><option value="&lt;b&gt;Markup&lt;/b&gt; &amp; &quot;quotes&quot;">&lt;b&gt;Markup&lt;/b&gt; &amp; &quot;quotes&quot;</option><option value="Other">Other</option></select></p><p><label for="topicOther">Tell us the topic (Other)</label><br/><input id="topicOther" maxLength="200" name="topicOther"/></p><p><label for="message">Anything else we should know (optional)</label><br/><textarea id="message" name="message" rows="5" maxLength="2000"></textarea></p><div aria-hidden="true" style="position:absolute;left:-10000px"><label>Leave this empty<input type="text" tabindex="-1" autoComplete="off" name="website"/></label></div><button type="submit">Send request</button></form>"`)
    expect((await notify('5')).match(/<form[\s\S]*<\/form>/)![0]).toMatchInlineSnapshot(`"<form action="/api/signups/subscribe" method="post"><input type="hidden" name="pillar" value="5"/><p><label for="email">Email address</label><br/><input id="email" type="email" required="" maxLength="254" autoComplete="email" name="email"/></p><p><input id="isAdult" type="checkbox" required="" name="isAdult"/><label for="isAdult"> I am 18 or older</label></p><p><input id="marketingConsent" type="checkbox" name="marketingConsent"/><label for="marketingConsent"> You may also send me news and offers (optional)</label></p><div aria-hidden="true" style="position:absolute;left:-10000px"><label>Leave this empty<input type="text" tabindex="-1" autoComplete="off" name="website"/></label></div><button type="submit">Notify me</button></form>"`)
  })

  it('offers the topics staff keep, with "Other", and shows their words as words', async () => {
    const html = await quote()
    expect(html).toContain('<option value="Leadership">Leadership</option>')
    expect(html).toContain('<option value="Other">Other</option>')
    expect(html).toContain('&lt;b&gt;Markup&lt;/b&gt; &amp; &quot;quotes&quot;')
    expect(html).not.toContain('<b>Markup')
  })

  it('gives every topic a value of its own, so topics with spaces at the ends or inside can be chosen', async () => {
    await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 'Plain' }, { label: '<b>Markup</b> & "quotes"' }] } })
    const html = await quote()
    const topic = html.match(/<select[^>]*name="topic"[\s\S]*?<\/select>/)?.[0] ?? ''
    const options = [...topic.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].filter((m) => !m[1].includes('disabled'))
    expect(options.length).toBe(3)
    for (const [, attrs] of options) expect(attrs, attrs).toMatch(/value="/)
    expect(topic).toContain('value="Plain"')
    expect(topic).toContain('value="Other"')
    expect(topic).toContain('value="&lt;b&gt;Markup&lt;/b&gt; &amp; &quot;quotes&quot;"')
  })

  it('needs the text of "Other" only when "Other" is all there is', async () => {
    const withList = await quote()
    expect(control(withList, 'topicOther')).not.toContain('required')
    await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [] } })
    try {
      const empty = await quote()
      expect(control(empty, 'topicOther')).toContain('required')
    } finally {
      await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 'Leadership' }, { label: '<b>Markup</b> & "quotes"' }], pillars: [{ pillar: '5', brandName: 'Digital <i>Example</i>' }] } })
    }
  })

  it('has a trap field that only a bot can fill: out of sight, out of the tab order, away from screen readers', async () => {
    const html = await quote()
    const trap = html.match(/<div aria-hidden="true"[^>]*>[\s\S]*?<\/div>/)?.[0] ?? ''
    expect(trap).toContain('name="website"')
    expect(trap).toContain('tabindex="-1"')
    expect(trap.toLowerCase()).toContain('autocomplete="off"')
    expect(html.indexOf('name="website"')).toBeGreaterThan(html.indexOf('name="message"'))
  })

  it('says "we got it" and shows no form after a send', async () => {
    const html = await quote({ done: '1' })
    expect(html).toContain('We got your request')
    expect(html).not.toContain('<form')
  })

  it('lists what went wrong by field name, and shows nothing it does not know', async () => {
    const html = await quote({ error: ['email', 'teamSize', '<script>alert(1)</script>', '__proto__', 'constructor', 'toString'] })
    expect(html).toContain('role="alert"')
    expect(html).toContain('Enter a valid email address.')
    expect(html).toContain('Enter a whole number')
    expect(html).not.toContain('alert(1)')
    expect(html).not.toMatch(/__proto__|constructor|function/)
    expect(await quote({ error: 'limit' })).toContain('Too many tries')
    expect(await quote({ error: '<script>' })).not.toContain('role="alert"')
  })
})

describe('/notify/<pillar>', () => {
  it('exists for pillars 2, 3 and 5 only', async () => {
    for (const pillar of ['2', '3', '5']) expect(await notify(pillar)).toContain(`name="pillar" value="${pillar}"`)
    for (const pillar of ['1', '4', '6', '0', 'abc', '2 ', '../2', '<script>']) {
      await expect(notify(pillar), pillar).rejects.toMatchObject({ digest: expect.stringContaining('404') })
    }
  })

  it('is a plain form with a required 18+ tick and a separate marketing box that starts unticked', async () => {
    const html = await notify('5')
    expect(form(html)).toEqual({ method: 'post', action: '/api/signups/subscribe' })
    expect(html).not.toContain('<script')
    expect(control(html, 'isAdult')).toContain('required')
    expect(control(html, 'isAdult')).toContain('type="checkbox"')
    expect(control(html, 'marketingConsent')).not.toMatch(/required|checked/)
    expect(control(html, 'marketingConsent')).toContain('type="checkbox"')
    for (const name of ['email', 'isAdult', 'marketingConsent']) expect(html).toContain(`<label for="${name}">`)
    expect(control(html, 'email')).toContain('required')
    expect(html).toContain('name="website"')
  })

  it('names the list from the settings, as words, and says "we got it" after a send', async () => {
    expect(await notify('5')).toContain('Digital &lt;i&gt;Example&lt;/i&gt;')
    expect(await notify('2')).toContain('list 2') // no real names in the repo: without settings it says so plainly
    const done = await notify('5', { done: '1' })
    expect(done).toContain('an email is on its way')
    expect(done).not.toContain('<form')
  })
})

describe('the pages behind the email links', () => {
  it('show a button and change nothing until it is pressed', async () => {
    const mail = fakeMail(payload)
    const body = signupBody()
    await api('POST', '/signups/subscribe', body)
    await settle()
    const token = tokenOf(mail.at(-1)!.html, 'confirm')
    for (const [Page, path] of [[ConfirmPage, 'confirm'], [UnsubscribePage, 'unsubscribe']] as const) {
      const html = renderToStaticMarkup(await Page({ searchParams: Promise.resolve({ token }) }))
      expect(form(html)).toEqual({ method: 'post', action: `/api/signups/${path}` })
      expect(html).toContain(`<input type="hidden" name="token" value="${token}"/>`)
      expect(html).toContain('<button type="submit">')
    }
    const row = (await signupsOf(payload, body.email))[0]
    expect(row.confirmed_at).toBeNull() // opened twice, nothing happened
  })

  it('the confirm page says that confirming also agrees to marketing emails, only when the box was ticked', async () => {
    const mail = fakeMail(payload)
    const [plain, ticked] = [signupBody(), signupBody({ marketingConsent: true })]
    await api('POST', '/signups/subscribe', plain)
    await api('POST', '/signups/subscribe', ticked)
    await settle()
    const page = async (to: string) =>
      renderToStaticMarkup(await ConfirmPage({ searchParams: Promise.resolve({ token: tokenOf(mail.findLast((m) => m.to === to)!.html, 'confirm') }) }))
    expect(await page(ticked.email)).toMatch(/news and offers/)
    expect(await page(plain.email)).not.toMatch(/news and offers|marketing/i)
    // A token that is not ours shows no notice and no database error.
    expect(renderToStaticMarkup(await ConfirmPage({ searchParams: Promise.resolve({ token: 'a'.repeat(64) }) }))).not.toMatch(/news and offers/)
    expect(renderToStaticMarkup(await ConfirmPage({ searchParams: Promise.resolve({ token: "x' OR '1'='1" }) }))).not.toMatch(/news and offers/)
  })

  it('show the token only as a value in the form, escaped, and say the link is wrong when it is missing', async () => {
    const hostile = '"><script>alert(1)</script>'
    const html = renderToStaticMarkup(await UnsubscribePage({ searchParams: Promise.resolve({ token: hostile }) }))
    expect(html).not.toContain('<script>')
    expect(html).toContain('&quot;&gt;&lt;script&gt;')
    for (const query of [{}, { token: ['a', 'b'] }, { error: '1' }]) {
      const page = renderToStaticMarkup(await ConfirmPage({ searchParams: Promise.resolve(query) }))
      expect(page, JSON.stringify(query)).toContain('does not work any more')
      expect(page).not.toContain('<form')
    }
    expect(renderToStaticMarkup(await ConfirmPage({ searchParams: Promise.resolve({ done: '1' }) }))).toContain('is confirmed')
  })

  it('keep the token out of a Referer header', async () => {
    const { metadata } = await import('../src/app/(frontend)/(site)/notify/unsubscribe/page')
    expect((await import('../src/app/(frontend)/(site)/notify/confirm/page')).metadata.referrer).toBe('no-referrer')
    expect(metadata.referrer).toBe('no-referrer')
  })
})
