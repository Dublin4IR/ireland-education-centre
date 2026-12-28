import type { Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'
import { codeWasUsed, useCode } from '../src/db/formRate'
import { clearOldLogs } from '../src/jobs/cleanUp'
import { payloadInstance } from './helpers'

// The rows that remember used 2-step codes: how long they stay (src/db/formRate.ts).

let payload: Payload
beforeAll(async () => void (payload = await payloadInstance()))
afterAll(() => payload.destroy())
beforeEach(() => payload.db.pool.query('DELETE FROM form_rate'))

const age = (minutes: number) => payload.db.pool.query(`UPDATE form_rate SET count = count - $1 WHERE hour = 'infinity'`, [minutes])

it('the daily clean-up leaves a used code, and removes an old counter', async () => {
  expect([await useCode(payload, 'p', '123456'), await useCode(payload, 'p', '123456')]).toEqual([true, false])
  await payload.db.pool.query(`INSERT INTO form_rate VALUES ('old', now() - interval '2 days', 1)`)
  await (clearOldLogs.handler as (args: object) => Promise<unknown>)({ req: { payload } })
  expect(await codeWasUsed(payload, 'p', '123456')).toBe(true)
  expect((await payload.db.pool.query('SELECT count(*)::int AS n FROM form_rate')).rows[0].n).toBe(1)
})

it('the next code used, by anybody, removes those older than 10 minutes, and touches nothing else', async () => {
  await payload.db.pool.query(`INSERT INTO form_rate VALUES ('f', date_trunc('hour', now()), 1)`)
  await useCode(payload, 'p', '111111')
  await age(9)
  await useCode(payload, 'q', '222222')
  expect(await codeWasUsed(payload, 'p', '111111'), 'after 9 minutes').toBe(true)
  await age(5)
  await useCode(payload, 'q', '333333')
  expect([await codeWasUsed(payload, 'p', '111111'), await codeWasUsed(payload, 'q', '222222')], 'after 14 and 5').toEqual([false, true])
  expect((await payload.db.pool.query(`SELECT count FROM form_rate WHERE key_hash = 'f'`)).rows).toEqual([{ count: 1 }])
})
