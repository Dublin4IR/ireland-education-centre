import { registerHooks } from 'node:module'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { statements } from './connections.helpers'
import { newStaff, payloadInstance } from './helpers'

// Our fee and date boxes are drawn anew in every answer to a change on a staff form (KEEP_BOX in src/facts/dates.ts): that is the
// price of a pause in typing. The intake form has the most of them. Measured on 30 Dec 2026: 5,985 letters
// and 0.3 ms with 7 boxes, before that 1,738 letters and 0.1 ms.
const LETTERS = 8000
const MS = 5 // the middle of 50 answers

// Payload's own files import style sheets, which Node cannot load.
registerHooks({ load: (url, context, next) => (/\.s?css$/.test(url) ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) })
// Every box is one that the browser draws, so the answer holds what it is given and not the box itself.
const box = Object.assign(() => null, { $$typeof: Symbol.for('react.client.reference') })

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
  payload.importMap = new Proxy({}, { get: () => box })
})
afterAll(() => payload.destroy())

it(`one answer while typing in an intake is at most ${LETTERS} letters, takes at most ${MS} ms and asks the database nothing`, async () => {
  const user = await payload.findByID({ collection: 'users', id: (await newStaff(payload, 'admin')).id })
  const req = await createLocalReq({ user: { ...user, collection: 'users', _strategy: 'totp' } as never }, payload)
  const { buildFormState } = await import('@payloadcms/ui/utilities/buildFormState')
  type State = Record<string, { customComponents?: { Field?: unknown } }>
  const answer = async (formState: object, renderAllFields = false) =>
    ((await buildFormState({ collectionSlug: 'offerings', docPermissions: { fields: true }, docPreferences: null, formState, operation: 'update', renderAllFields, req, schemaPath: 'offerings', skipValidation: false } as never)) as { state: State }).state
  // The browser sends the state back without the boxes.
  const sentBack = (state: State) => Object.fromEntries(Object.entries(state).map(([name, field]) => [name, { ...field, customComponents: undefined }]))
  let last = await answer({}, true)
  const times: number[] = []
  for (let i = 0; i < 50; i++) {
    const sent = sentBack(last)
    const from = performance.now()
    last = await answer(sent)
    times.push(performance.now() - from)
  }
  const letters = JSON.stringify(last).length
  const middle = times.sort((a, b) => a - b)[25]
  expect(Object.values(last).filter((f) => f.customComponents?.Field)).toHaveLength(7)
  expect(await statements(payload, () => answer(sentBack(last)))).toBe(0)
  expect(letters).toBeLessThanOrEqual(LETTERS)
  expect(middle).toBeLessThan(MS)
})
