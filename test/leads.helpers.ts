import config from '@payload-config'
import { handleEndpoints, type Payload } from 'payload'
import { newEmail } from './accounts.helpers'

export const quoteBody = (more: object = {}) => ({
  companyName: 'Example Ltd',
  contactName: 'Sam Example',
  email: newEmail(),
  teamSize: 20,
  topic: 'Other',
  topicOther: 'Something new',
  message: 'We would like a quote.',
  ...more,
})
export const signupBody = (more: object = {}) => ({ email: newEmail(), pillar: '5', isAdult: true, ...more })

// The hourly limit remembers earlier runs, so a run starts somewhere else and never uses an address twice.
let next = Math.floor(Math.random() * 40_000)
export const ip = () => `10.${1 + Math.floor(next / 62_500)}.${Math.floor(next / 250) % 250}.${(next++ % 250) + 1}`

// A plain HTML form post, the way a browser sends it from a page without JavaScript. Not through `api()`, which
// parses every answer as JSON.
export const form = async (path: string, fields: Record<string, string>, address = ip()) => {
  const res = await handleEndpoints({
    config,
    request: new Request(`http://localhost:3000/api${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-vercel-forwarded-for': address, origin: 'http://localhost:3000' },
      body: new URLSearchParams(fields).toString(),
    }),
  })
  return { status: res.status, location: res.headers.get('location'), text: await res.text() }
}

export const q = async (payload: Payload, text: string, values: unknown[] = []) => (await payload.db.pool.query(text, values)).rows
export const quotesOf = (payload: Payload, email: string) => q(payload, 'SELECT * FROM quote_requests WHERE email = $1', [email.toLowerCase()])
export const signupsOf = (payload: Payload, email: string) => q(payload, 'SELECT * FROM signups WHERE email = $1', [email.toLowerCase()])
export const tokenOf = (html: string, page: 'confirm' | 'unsubscribe') => html.match(new RegExp(`/notify/${page}\\?token=([0-9a-f]+)`))?.[1] ?? ''
