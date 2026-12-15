import config from '@payload-config'
import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload, type Payload, type PayloadRequest } from 'payload'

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

// Runs with no saved settings, in a transaction that is rolled back, so local settings stay as they are.
export const withEmptySettings = async (payload: Payload, run: (req: PayloadRequest) => Promise<void>) => {
  const transactionID = (await payload.db.beginTransaction())!
  try {
    const { db } = (payload.db as unknown as PostgresAdapter).sessions[transactionID]
    for (const t of ['site_settings', '_site_settings_v', 'retention_settings', '_retention_settings_v']) await db.execute(`DELETE FROM ${t}`)
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    await run(req)
  } finally {
    await payload.db.rollbackTransaction(transactionID)
  }
}
