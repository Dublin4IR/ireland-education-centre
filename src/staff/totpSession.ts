import { cookies } from 'next/headers.js'
import { getCookieExpiration, jwtSign, type AuthStrategy, type PayloadRequest, type SanitizedCollectionConfig } from 'payload'

// payload-totp's cookie only says "this person entered a code in the last 2 hours", not in which session. So a pass made in
// one session, or before a 2-step reset, would open another one that knows only the password. Here the pass names its
// session, and it counts in that one alone.

type StaffUser = { id: string; _sid?: string; _strategy?: string }
export const hasPass = (user: PayloadRequest['user']) => (user as StaffUser | null)?._strategy === 'totp'

// The only place that writes a pass. Same cookie as payload-totp's setCookie, with the session id inside.
export const givePass = async ({ payload, user }: Pick<PayloadRequest, 'payload' | 'user'>): Promise<void> => {
  const { id, _sid: sid } = user as unknown as StaffUser
  if (!sid) throw new Error('2-step pass: this login has no session')
  const { auth } = payload.collections.users.config
  const { token } = await jwtSign({
    fieldsToSign: { originalStrategy: 'local-jwt', userId: id, sid }, // the password login: no other one has sessions
    secret: payload.secret,
    tokenExpiration: auth.tokenExpiration,
  })
  const { domain, sameSite, secure } = auth.cookies
  ;(await cookies()).set(`${payload.config.cookiePrefix}-totp`, token, {
    domain: domain ?? undefined,
    expires: getCookieExpiration({ seconds: auth.tokenExpiration }),
    httpOnly: true,
    path: '/',
    sameSite: typeof sameSite === 'string' ? (sameSite.toLowerCase() as 'lax' | 'none' | 'strict') : sameSite ? 'strict' : undefined,
    secure,
  })
}

export const bindTotpToSession = (users: SanitizedCollectionConfig): void => {
  if (!users.auth.strategies.some((s) => s.name === 'totp')) throw new Error('payload-totp strategy not found')
  users.auth.strategies = users.auth.strategies.map((strategy): AuthStrategy =>
    strategy.name !== 'totp'
      ? strategy
      : {
          ...strategy,
          authenticate: async (args) => {
            const result = await strategy.authenticate(args)
            const user = result.user as StaffUser | null
            if (!user) return result
            // The strategy has just checked the signature of this same cookie, and that the login's session still exists.
            const token = (await cookies()).get(`${args.payload.config.cookiePrefix}-totp`)?.value ?? ''
            const { sid } = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { sid?: unknown }
            return !!user._sid && sid === user._sid ? result : { user: null } // falls through to the password-only login
          },
        },
  )
  // The add-on's hook makes a new pass from any cookie it can read, and without the session id. Ours takes its place.
  // Function names do not survive the build, so it is known by being the only one: a second hook has to be sorted out here.
  if (users.hooks.afterRefresh.length !== 1) throw new Error('payload-totp refresh hook not found, or not alone')
  users.hooks.afterRefresh = [
    async ({ req }) => {
      if (hasPass(req.user)) await givePass(req)
    },
  ]
}
