import config from '@payload-config'
import { redirect } from 'next/navigation'
import { getPayload } from 'payload'
import { accountId } from '../access'
import { STAFF_ONLY } from '../app/(frontend)/account/_lib/next'

// A signed-in student or company person has no business in the panel. The rules refuse them everything there, but
// payload-totp would show them its 2-step setup page, so they go first to a page that says who is signed in.
export const keepAccountsOutOfAdmin = async (headers: Headers): Promise<void> => {
  const { user } = await (await getPayload({ config })).auth({ headers })
  if (accountId(user)) redirect(STAFF_ONLY)
}
