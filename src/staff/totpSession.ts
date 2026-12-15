import { cookies } from 'next/headers.js'
import type { AuthStrategy, SanitizedCollectionConfig } from 'payload'

// payload-totp's cookie only says "this person entered a code in the last 2 hours". It is tied neither to the
// session nor to the secret, so after a 2-step reset an old cookie plus the password would still count as
// 2-step passed. Here it counts only for a session that already existed when the cookie was made.
export const bindTotpToSession = (users: SanitizedCollectionConfig): void => {
  if (!users.auth.strategies.some((s) => s.name === 'totp')) throw new Error('payload-totp strategy not found')
  users.auth.strategies = users.auth.strategies.map((strategy): AuthStrategy =>
    strategy.name !== 'totp'
      ? strategy
      : {
          ...strategy,
          authenticate: async (args) => {
            const result = await strategy.authenticate(args)
            const user = result.user as { _sid?: string; sessions?: { id: string; createdAt?: string | null }[] | null } | null
            if (!user) return result
            // The strategy has just checked the signature of this same cookie.
            const token = (await cookies()).get(`${args.payload.config.cookiePrefix}-totp`)?.value ?? ''
            const { iat } = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { iat: number }
            const started = user.sessions?.find((s) => s.id === user._sid)?.createdAt
            const sameSession = !!started && iat >= Math.floor(new Date(started).getTime() / 1000)
            return sameSession ? result : { user: null } // falls through to the password-only login
          },
        },
  )
  // The add-on's refresh hook re-issues any cookie it can read, which would make an old one new again.
  users.hooks.afterRefresh = users.hooks.afterRefresh.map(
    (hook) => (args) => ((args.req.user as { _strategy?: string } | null)?._strategy === 'totp' ? hook(args) : undefined),
  )
}
