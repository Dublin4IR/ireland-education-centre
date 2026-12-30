import config from '@payload-config'
import { sql } from '@payloadcms/db-postgres'
import { headers } from 'next/headers.js'
import { redirect } from 'next/navigation'
import { getPayload, type Payload } from 'payload'
import { cache } from 'react'
import { accountId } from '../../../../access'
import type { Account, User } from '../../../../payload-types'
import { COMPANY_HOME, HOME, signInPath } from './next'

// For the menu on every page (src/site/SiteShell.tsx). Never through `cached` of src/site/versioned.ts: that one is shared by all.
// `cache`: the layout and the page ask in one render, and the database is asked once. Without a login cookie it is not asked at all.
// `came`: a login cookie was sent. With it and no user the login has ended, or the database is down.
export const login = cache(async (): Promise<{ payload: Payload; user: Account | User | null; came: boolean }> => {
  const [payload, sent] = [await getPayload({ config }), await headers()]
  const came = Boolean(sent.get('cookie')?.includes(`${payload.config.cookiePrefix}-token=`))
  const { user } = came ? await payload.auth({ headers: sent }) : { user: null }
  return { payload, user: user as Account | User | null, came }
})

export const whoIsHere = cache(async (): Promise<{ payload: Payload; user: Account | User | null }> => {
  const { payload, user, came } = await login()
  // Payload answers "nobody" when the database is down too. Someone who sent a login cookie then gets the error page and
  // not the sign-in form: this throws if the database still does not answer.
  if (!user && came) await payload.db.drizzle.execute(sql`SELECT 1`)
  return { payload, user }
})

export const isStudent = (user: Account | User | null): user is Account => Boolean(accountId(user)) && (user as Account).kind === 'student'

export const isCompany = (user: Account | User | null): user is Account => Boolean(accountId(user)) && (user as Account).kind === 'company'

// The start page of this person.
export const homeOf = (user: Account | User | null): string => (isCompany(user) ? COMPANY_HOME : HOME)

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
