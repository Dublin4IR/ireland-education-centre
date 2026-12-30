import { registerHooks } from 'node:module'
import { createLocalReq, type Field, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { newStaff, payloadInstance } from './helpers'

// "Edit many" in a staff list: each time a box is chosen, Payload's drawer asks the server for all boxes chosen so far and takes
// that answer for them. A box of ours that is missing there becomes Payload's own: 320 typed in a box called "(euro)" was then
// stored as 320 cents, and a date that cannot be read was dropped without a word.

// Payload's own files import style sheets, which Node cannot load.
registerHooks({ load: (url, context, next) => (/\.s?css$/.test(url) ? { format: 'module', source: '', shortCircuit: true } : next(url, context)) })

type Box = Field & { name: string; hidden?: boolean; unique?: boolean; admin?: { disableBulkEdit?: boolean; hidden?: unknown; readOnly?: boolean; components?: { Field?: unknown } } }
type State = Record<string, { customComponents?: { Field?: unknown }; lastRenderedPath?: string }>
let payload: Payload
let req: PayloadRequest
let build: (args: object) => Promise<{ state: State }>
beforeAll(async () => {
  payload = await payloadInstance()
  const user = await payload.findByID({ collection: 'users', id: (await newStaff(payload, 'admin')).id })
  req = await createLocalReq({ user: { ...user, collection: 'users', _strategy: 'totp' } as never }, payload)
  build = (await import('@payloadcms/ui/utilities/buildFormState')).buildFormState as never
})
afterAll(() => payload.destroy())

// As node_modules/@payloadcms/ui/dist/elements/EditMany/DrawerContent.js asks for it.
const choose = (slug: string, chosen: string[], formState: State) =>
  build({ collectionSlug: slug, docPermissions: { fields: true }, docPreferences: null, formState, mockRSCs: true, operation: 'update', req, schemaPath: slug, select: Object.fromEntries(chosen.map((name) => [name, true])), skipValidation: true }).then(({ state }) => state)

// The boxes of ours that the drawer offers (its `ignoreFromBulkEdit`).
const ourBoxes = () =>
  payload.config.collections
    .filter((c) => !c.disableBulkEdit)
    .flatMap((c) => (c.fields as Box[]).filter((f) => f.admin?.components?.Field && !f.hidden && !f.unique && !f.admin.disableBulkEdit && !f.admin.readOnly && f.admin.hidden !== true).map((f) => ({ slug: c.slug as string, name: f.name })))

it('a fee or date box stays ours when other boxes are chosen after it', async () => {
  const boxes = ourBoxes()
  expect(boxes.map(({ slug, name }) => `${slug}.${name}`)).toEqual(expect.arrayContaining(['offerings.feeNonEuCents', 'offerings.feeEuCents', 'offerings.applicationDeadline', 'offerings.checkedOn', 'cost-figures.amountCents', 'courses.archivedAt', 'scholarships.deadline']))
  const lost: string[] = []
  for (const { slug, name } of boxes) {
    const other = boxes.find((b) => b.slug === slug && b.name !== name)?.name ?? 'sourceUrl'
    const first = await choose(slug, [name], {})
    expect(first[name]?.customComponents?.Field, `${slug}.${name} chosen first`).toBeTruthy()
    const second = await choose(slug, [name, other], first)
    const third = await choose(slug, [name, other], second)
    if (!second[name]?.customComponents?.Field || !third[name]?.customComponents?.Field) lost.push(`${slug}.${name}`)
  }
  expect(lost).toEqual([])
})
