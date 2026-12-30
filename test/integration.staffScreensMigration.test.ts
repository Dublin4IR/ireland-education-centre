import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import config from '@payload-config'
import { migrations } from '../src/migrations'

let payload: Awaited<ReturnType<typeof getPayload>>
beforeAll(async () => {
  payload = await getPayload({ config })
})
afterAll(() => payload.destroy())

it('undoing the staff screens migration keeps the log rows, refuses new `created` ones, and it can be done again', async () => {
  const transactionID = (await payload.db.beginTransaction())!
  try {
    const { db } = (payload.db as unknown as PostgresAdapter).sessions[transactionID]
    const req = await createLocalReq({}, payload)
    req.transactionID = transactionID
    const last = migrations.find((m) => m.name.endsWith('_staff_screens'))!
    const insert = `INSERT INTO totp_reset_log (user_id, reset_by, action) VALUES (gen_random_uuid(), gen_random_uuid(), 'created') RETURNING id`
    const { id } = (await db.execute(insert)).rows[0]
    const kept = async () => (await db.execute(`SELECT action FROM totp_reset_log WHERE id = ${id}`)).rows
    await last.down({ db, payload, req } as never)
    expect(await kept()).toEqual([{ action: 'created' }])
    await db.execute('SAVEPOINT s')
    await expect(db.execute(insert)).rejects.toMatchObject({ cause: { constraint: 'totp_reset_log_action_check' } })
    await db.execute('ROLLBACK TO SAVEPOINT s')
    await last.up({ db, payload, req } as never)
    expect(await kept()).toEqual([{ action: 'created' }])
    expect((await db.execute(insert)).rows).toHaveLength(1)
  } finally {
    await payload.db.rollbackTransaction(transactionID)
  }
})
