import config from '@payload-config'
import { headers } from 'next/headers.js'
import { redirect } from 'next/navigation'
import { getPayload, type Payload } from 'payload'
import { accountId } from '../../../../access'
import type { Account, User } from '../../../../payload-types'
import { signInPath } from './next'

export const whoIsHere = async (): Promise<{ payload: Payload; user: Account | User | null }> => {
  const payload = await getPayload({ config })
  const { user } = await payload.auth({ headers: await headers() })
  return { payload, user: user as Account | User | null }
}

export const isStudent = (user: Account | User | null): user is Account => Boolean(accountId(user)) && (user as Account).kind === 'student'

// Every student page calls this itself, first: a layout is not run again for each page. Anyone else (visitor, company,
// staff) goes to the sign-in page, which says why. `path` is where they come back to.
// Pass `user` with `overrideAccess: false` to every read. Never hand it whole to a client component.
export const student = async (path: string): Promise<{ payload: Payload; user: Account }> => {
  const { payload, user } = await whoIsHere()
  if (!isStudent(user)) redirect(signInPath(path))
  return { payload, user }
}
