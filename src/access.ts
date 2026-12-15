import type { Access, FieldAccess } from 'payload'

type Role = 'admin' | 'adviser' | 'editor' | 'sales' | 'builder' | 'teacher' | 'fineanswer'
type WithRole = { collection?: string; role?: Role; id?: string | number; deactivatedAt?: string | null; _strategy?: string } | null | undefined

// G14: every operation starts from denyAll and each role is added on purpose.
export const denyAll: Access = () => false

// A deactivated person is nobody, even if a session of theirs were still around (D-144).
export const isStaff = (user: WithRole): boolean => user?.collection === 'users' && !user.deactivatedAt
export const hasRole = (user: WithRole, ...roles: Role[]): boolean =>
  isStaff(user) && !!user?.role && roles.includes(user.role)

export const adminOnly: Access = ({ req }) => hasRole(req.user as WithRole, 'admin')
export const adminOnlyField: FieldAccess = ({ req }) => hasRole(req.user as WithRole, 'admin')

// Staff read their own row; Admin reads every row.
export const adminOrSelf: Access = ({ req }) => {
  const user = req.user as WithRole
  if (hasRole(user, 'admin')) return true
  if (isStaff(user) && user?.id) return { id: { equals: user.id } }
  return false
}

// For field rules on collections and globals the public reads: there the 2-step wrapper is off (G13).
export const verifiedStaffField: FieldAccess = ({ req }) => {
  const user = req.user as WithRole
  return isStaff(user) && user?._strategy === 'totp'
}
