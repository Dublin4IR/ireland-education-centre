import config from '@payload-config'
import { getPayload, type Payload } from 'payload'

export const payloadInstance = (): Promise<Payload> => getPayload({ config })

type Role = 'admin' | 'adviser' | 'editor' | 'sales' | 'builder' | 'teacher' | 'fineanswer'

// A staff user as Payload passes it to access rules. `_strategy: 'totp'` means
// 2-step was passed in this session (payload-totp's totpAccess).
export const staff = (id: string, role: Role, verified = true) => ({
  id,
  role,
  collection: 'users' as const,
  email: `${role}@test.invalid`,
  ...(verified ? { _strategy: 'totp' } : {}),
})

export const newStaff = (payload: Payload, role: Role) =>
  payload.create({
    collection: 'users',
    data: { name: role, role, email: `${role}-${crypto.randomUUID()}@test.invalid`, password: 'not-a-real-password-1' },
  })
