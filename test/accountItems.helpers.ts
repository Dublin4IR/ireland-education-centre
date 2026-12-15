import type { Payload } from 'payload'
import { api, newAccount, newEmail, signIn } from './accounts.helpers'

export const signedIn = async (payload: Payload, more: object = {}) => {
  const email = newEmail()
  const { id } = await newAccount(payload, { email, ...more })
  const { cookie } = await signIn(email)
  const post = (path: string, body: unknown) => api('POST', path, body, { cookie })
  const saved = async () => (await api('GET', '/saved-items', undefined, { cookie })).json.docs as Record<string, unknown>[]
  const me = async () => (await api('GET', '/accounts/me', undefined, { cookie })).json.user
  return { id, email, cookie, post, saved, me }
}
