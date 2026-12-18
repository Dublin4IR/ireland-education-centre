import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'
import { headers } from 'next/headers.js'
import { redirect } from 'next/navigation'
import { getPayload, type Payload } from 'payload'
import { cache } from 'react'
import { accountId } from '../../../../access'
import type { Account, User } from '../../../../payload-types'
import { COMPANY_HOME, signInPath } from './next'

// `cache`: the layout and the page ask in one render, and the database is asked once.
export const whoIsHere = cache(async (): Promise<{ payload: Payload; user: Account | User | null }> => {
  const payload = await getPayload({ config })
  const sent = await headers()
  const { user } = await payload.auth({ headers: sent })
  // Payload answers "nobody" when the database is down too. Someone who sent a login cookie then gets the error page and
  // not the sign-in form: this throws if the database still does not answer.
  if (!user && sent.get('cookie')?.includes(`${payload.config.cookiePrefix}-token=`)) await payload.db.drizzle.execute(sql`SELECT 1`)
  return { payload, user: user as Account | User | null }
})

export const isStudent = (user: Account | User | null): user is Account => Boolean(accountId(user)) && (user as Account).kind === 'student'

export const isCompany = (user: Account | User | null): user is Account => Boolean(accountId(user)) && (user as Account).kind === 'company'

// Every student page calls this itself, first: a layout is not run again for each page. A company person goes to the
// company home (a bookmark, or the link after "forgot password"); anyone else (visitor, staff) goes to the sign-in page,
// which says why. `path` is where they come back to.
// Pass `user` with `overrideAccess: false` to every read. Never hand it whole to a client component.
export const student = async (path: string): Promise<{ payload: Payload; user: Account }> => {
  const { payload, user } = await whoIsHere()
  if (isCompany(user)) redirect(COMPANY_HOME)
  if (!isStudent(user)) redirect(signInPath(path))
  return { payload, user }
}

// The same for the company pages (src/app/(frontend)/account/company). Which companies, and as what, each page reads
// itself from `company_members` (src/companies/data.ts): Payload's rules give company people nothing there.
export const companyPerson = async (path: string): Promise<{ payload: Payload; user: Account }> => {
  const { payload, user } = await whoIsHere()
  if (!isCompany(user)) redirect(signInPath(path))
  return { payload, user }
}
