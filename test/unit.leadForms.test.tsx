// @vitest-environment happy-dom
import { act, type ReactElement } from 'react'
import { createRoot, hydrateRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NotifyForm, QuoteForm } from '../src/leads/forms'
import { checkQuote, MAX_MESSAGE } from '../src/leads/rules'
import { text } from '../src/leads/text'
import { Problems } from '../src/leads/ui'
import { run } from './a11y.wcag22.helpers'

// The two public forms in a fake browser, with a fake fetch (W2).
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let sent: { url: string; body: Record<string, unknown> }[]
let answer: () => Promise<Response>
let page: HTMLElement
let root: Root
beforeEach(() => {
  sent = []
  answer = async () => Response.json({ message: text.quote.done }) // what the server says (point 9 of fix round 5)
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { body: string }) => (sent.push({ url, body: JSON.parse(init.body) }), answer())))
  page = document.body.appendChild(document.createElement('main'))
})
afterEach(async () => {
  await act(async () => root.unmount())
  page.remove()
  vi.unstubAllGlobals()
})
const show = (form: ReactElement) => act(async () => void (root = createRoot(page)).render(form))
const box = (name: string) => page.querySelector(`[name="${name}"]`) as HTMLInputElement
const type = (name: string, value: string) => act(async () => void ((box(name).value = value), box(name).dispatchEvent(new Event('input', { bubbles: true }))))
const send = () => act(async () => void page.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
const refusal = (errors: Record<string, string>) => async () =>
  Response.json({ errors: [{ message: 'The following fields are invalid', data: { errors: Object.entries(errors).map(([path, message]) => ({ path, message })) } }] }, { status: 400 })
const alert = () => page.querySelector('[role=alert]')?.textContent
const reasons = () => Object.fromEntries([...page.querySelectorAll('[aria-invalid="true"]')].map((e) => [e.id, reasonAt(e.id)]))
const reasonAt = (name: string) => document.getElementById(box(name).getAttribute('aria-describedby') ?? '')?.textContent

const TYPED = { companyName: 'Sample Foods', contactName: 'Demo Person', email: 'demo@test.invalid', teamSize: '12', topic: 'Leadership', topicOther: '', message: 'Two\nlines' }
const fill = async () => {
  for (const [name, value] of Object.entries(TYPED)) await type(name, value)
}
const kept = () => Object.fromEntries(Object.keys(TYPED).map((name) => [name, box(name).value]))

describe('the quote form', () => {
  const quote = <QuoteForm topics={['Leadership']}><p>Intro</p></QuoteForm>

  it('sends what was typed to the same address, and shows the thanks in place of the form, with the focus', async () => {
    await show(quote)
    await fill()
    await send()
    expect(sent).toEqual([{ url: '/api/quote-requests/submit', body: { ...TYPED, website: '' } }])
    expect(page.querySelector('form')).toBeNull()
    expect(page.textContent).toBe(text.quote.done)
    expect(document.activeElement).toBe(page.querySelector('[role=status]'))
  })

  it("shows the server's words, which say where the request is found", async () => {
    await show(quote)
    await fill()
    const words = 'We got your request. You find it on the page of Sample Foods. Someone will be in touch.'
    answer = async () => Response.json({ message: words })
    await send()
    expect(page.textContent).toBe(words)
  })

  it("keeps every box after a refusal, with the server's words at the boxes and the focus in the first wrong one", async () => {
    await show(quote)
    await fill()
    answer = refusal({ teamSize: 'Not <b>this</b>', email: 'Enter a valid email address.' })
    await send()
    expect(kept()).toEqual(TYPED)
    expect(reasonAt('teamSize')).toBe('Not <b>this</b>') // words, never HTML
    expect(reasonAt('email')).toBe('Enter a valid email address.')
    expect([...page.querySelectorAll('[aria-invalid="true"]')].map((e) => e.id)).toEqual(['email', 'teamSize'])
    expect(document.activeElement).toBe(box('email'))
    expect(alert()).toBe(text.check)
    expect((await run(`<html lang="en"><body><main><h1>x</h1>${page.innerHTML}</main></body></html>`)).violations).toEqual([])
    answer = async () => Response.json({})
    await send() // the way out works after a mistake
    expect(page.textContent).toBe(text.quote.done)
  })

  it.each([
    ['too many tries', async () => Response.json({ errors: [{ message: 'Too many tries.' }] }, { status: 429 }), 'Too many tries.'],
    ['no connection', async () => Promise.reject(new TypeError('Failed to fetch')), text.noAnswer],
    ['an answer that is not ours', async () => new Response('<h1>Bad gateway</h1>', { status: 502 }), text.noAnswer],
    ['a reason with no box', refusal({ other: 'About something else.' }), `${text.check} About something else.`],
  ])('keeps every box after %s', async (_, reply, words) => {
    await show(quote)
    await fill()
    answer = reply
    await send()
    expect(kept()).toEqual(TYPED)
    expect(alert()).toBe(words)
    expect(page.querySelector('[aria-invalid]')).toBeNull()
  })

  it('sends once for two presses', async () => {
    let go!: (r: Response) => void
    answer = () => new Promise((resolve) => (go = resolve))
    await show(quote)
    await fill()
    await send()
    await send()
    expect(sent).toHaveLength(1)
    await act(async () => go(Response.json({})))
  })

  it('gives a reason at every wrong box at once, in the words of the server, and sends nothing', async () => {
    await show(quote)
    await fill()
    await type('companyName', ' ')
    await type('email', 'a@b')
    await type('message', 'x'.repeat(MAX_MESSAGE + 1))
    await send()
    expect(sent).toEqual([])
    expect(reasons()).toEqual({ companyName: 'Enter this, at most 200 characters.', email: 'Enter a valid email address.', message: 'Use at most 2,000 characters.' })
    expect(document.activeElement).toBe(box('companyName'))
    expect([box('companyName').value, box('email').value, box('message').value.length]).toEqual([' ', 'a@b', MAX_MESSAGE + 1])
  })

  it('takes a reason away as soon as its box is changed, leaves the others, and does not move the focus', async () => {
    await show(quote)
    await fill()
    await type('email', 'a@b')
    await type('teamSize', '0')
    await send()
    expect(Object.keys(reasons())).toEqual(['email', 'teamSize'])
    box('email').focus()
    await type('email', 'demo@test.invalid')
    expect(Object.keys(reasons())).toEqual(['teamSize'])
    expect(document.activeElement).toBe(box('email'))
    expect(alert()).toBe(text.check)
    await send()
    expect(Object.keys(reasons())).toEqual(['teamSize'])
    expect(document.activeElement).toBe(box('teamSize'))
    await type('teamSize', '5')
    expect([reasons(), alert()]).toEqual([{}, undefined])
    expect(sent).toEqual([])
  })

  it('takes the reason at "Tell us the topic" away when another topic is chosen', async () => {
    await show(quote)
    await fill()
    await type('topic', 'Other')
    await send()
    expect(Object.keys(reasons())).toEqual(['topicOther'])
    await type('topic', 'Leadership')
    expect(reasons()).toEqual({})
  })

  it('shows what a refusal without JavaScript said until the form is sent with it', async () => {
    await show(<QuoteForm topics={['Leadership']} problems={<Problems query={{ error: 'email' }} />}><p>Intro</p></QuoteForm>)
    expect(page.textContent).toContain(text.problems)
    await fill()
    await type('teamSize', '0')
    await send()
    expect(page.textContent).not.toContain(text.problems)
    expect(page.textContent).toContain('Intro')
    expect(page.querySelectorAll('[role=alert]')).toHaveLength(1)
  })

  it('needs "Tell us the topic" as soon as "Other" is chosen, and only then', async () => {
    await show(quote)
    expect(box('topicOther').required).toBe(false)
    await type('topic', 'Other')
    expect(box('topicOther').required).toBe(true)
    await type('topic', 'Leadership')
    expect(box('topicOther').required).toBe(false)
  })

  it('never cuts a long message: it counts as the server does, and refuses at the box before anything is sent', async () => {
    await show(quote)
    await fill()
    expect(box('message').getAttribute('maxlength')).toBeNull()
    const longest = `${'😀\n'.repeat(666)}  ` // 2,000: an emoji counts as two, a line break and a space at the end as one
    const accepted = (message: string) => !('message' in ((checkQuote({ message }, []) as { errors: object }).errors))
    expect([longest.length, accepted(longest), accepted(`${longest} `)]).toEqual([MAX_MESSAGE, true, false])
    await type('message', `${longest} `)
    expect(page.textContent).toContain('2,001 of 2,000 characters')
    expect(page.querySelector('[aria-live]')).toBeNull()
    await send()
    expect(sent).toEqual([])
    expect(reasonAt('message')).toBe('Use at most 2,000 characters.')
    expect(document.activeElement).toBe(box('message'))
    expect(box('message').value).toBe(`${longest} `)
    await type('message', longest)
    await send()
    expect(sent[0].body.message).toBe(longest)
  })

  it('takes over what was chosen and typed before the scripts were ready', async () => {
    page.innerHTML = renderToString(quote)
    expect(box('message').getAttribute('maxlength')).toBe('2000')
    expect(page.querySelector('form')!.noValidate).toBe(false)
    box('topic').value = 'Other'
    box('message').value = 'abc'
    await act(async () => void (root = hydrateRoot(page, quote)))
    expect([box('topic').value, box('topicOther').required, box('message').value]).toEqual(['Other', true, 'abc'])
    expect(page.textContent).toContain('3 of 2,000 characters')
    expect(page.querySelector('form')!.noValidate).toBe(true) // the browser's bubble names one box and stops the send
  })
})

describe('the notify-me form', () => {
  it('sends ticks as true or not at all, and keeps them after a refusal', async () => {
    await show(<NotifyForm pillar="5"><p>Intro</p></NotifyForm>)
    await type('email', 'demo@test.invalid')
    await act(async () => box('isAdult').click())
    answer = refusal({ email: 'Enter a valid email address.' })
    await send()
    expect(sent).toEqual([{ url: '/api/signups/subscribe', body: { pillar: '5', email: 'demo@test.invalid', isAdult: true, website: '' } }])
    expect([box('email').value, box('isAdult').checked, box('marketingConsent').checked]).toEqual(['demo@test.invalid', true, false])
    expect(document.activeElement).toBe(box('email'))
    answer = refusal({ isAdult: 'Please confirm that you are 18 or older.' })
    await send()
    expect(reasonAt('isAdult')).toBe('Please confirm that you are 18 or older.')
    expect(document.activeElement).toBe(box('isAdult'))
  })
  it('gives a reason at the address and at the tick at once, and sends nothing', async () => {
    await show(<NotifyForm pillar="5" problems={<Problems query={{ error: 'limit' }} />}><p>Intro</p></NotifyForm>)
    expect(alert()).toBe(text.limit)
    await type('email', 'a@b')
    await send()
    expect(sent).toEqual([])
    expect(reasons()).toEqual({ email: 'Enter a valid email address.', isAdult: 'Please confirm that you are 18 or older.' })
    expect(page.querySelectorAll('[role=alert]')).toHaveLength(1)
    await act(async () => box('isAdult').click())
    expect(Object.keys(reasons())).toEqual(['email'])
  })
})

describe('the news form', () => {
  it("keeps its own words, not the server's", async () => {
    await show(<NotifyForm pillar="5"><p>Intro</p></NotifyForm>)
    await type('email', 'demo@test.invalid')
    await act(async () => box('isAdult').click())
    answer = async () => Response.json({ message: 'something else' })
    await send()
    expect(page.textContent).toBe(text.notify.done)
  })
})
