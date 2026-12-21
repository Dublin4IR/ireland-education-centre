import type { Payload, PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { payloadInstance, withEmptySettings } from './helpers'
import { requireTx } from '../src/db/tables'
import { wholeDoc } from '../src/globals/wholeDoc'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

type Req = PayloadRequest
const rolledBack = (run: (req: Req) => Promise<void>) => withEmptySettings(payload, run)

it('retention settings give the defaults before anyone has saved them', () =>
  rolledBack(async (req) => {
    expect(await payload.findGlobal({ slug: 'retention-settings', req })).toMatchObject({
      tier1Months: 12,
      tier2Months: 72,
      leadsMonths: 12,
      unconfirmedAccountDays: 30,
      signinLogMonths: 12,
      dormantAccountMonths: 24,
      dormantWarningDays: 30,
      emptyCompanyMonths: 12,
    })
  }))

// A refused save ends its transaction, so each one gets its own.
const refused = (data: Record<string, unknown>) =>
  rolledBack(async (req) => {
    await expect(payload.updateGlobal({ slug: 'retention-settings', data: data as never, req }), JSON.stringify(data)).rejects.toThrow()
  })

it('retention settings refuse anything under each minimum, and values that are not whole numbers', async () => {
  const minimums = {
    tier1Months: 6,
    tier2Months: 24,
    leadsMonths: 3,
    unconfirmedAccountDays: 7,
    signinLogMonths: 3,
    dormantAccountMonths: 12,
    dormantWarningDays: 7,
    emptyCompanyMonths: 3,
  }
  for (const [name, min] of Object.entries(minimums)) {
    await rolledBack(async (req) => {
      const saved = (await payload.updateGlobal({ slug: 'retention-settings', data: { [name]: min }, req })) as unknown as Record<string, unknown>
      expect(saved[name]).toBe(min)
    })
    for (const bad of [min - 1, 0, -min, min + 0.5, null, 'forever', '']) await refused({ [name]: bad })
  }
})

it('tier 2 must stay longer than tier 1, whichever of the two is changed', async () => {
  await refused({ tier1Months: 72 })
  await refused({ tier1Months: 30, tier2Months: 30 })
  await rolledBack(async (req) => {
    expect(await payload.updateGlobal({ slug: 'retention-settings', data: { tier1Months: 71 }, req })).toMatchObject({ tier2Months: 72 })
  })
})

const status = (key: string, label = key) => ({ key, label, isClosing: false })
const save = (req: Req, applicationStatuses: ReturnType<typeof status>[]) => payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses }, req })
const makeTwo = (req: Req) => save(req, [status('received'), status('in_review')])

it('a status can get a new label, place or neighbour, and keeps its key', () =>
  rolledBack(async (req) => {
    await makeTwo(req)
    const { applicationStatuses } = await save(req, [status('closed'), status('in_review', 'Being checked'), status('received')])
    expect(applicationStatuses?.map((s) => s.key)).toEqual(['closed', 'in_review', 'received'])
  }))

it('a status key cannot be changed or removed, even by sending the row back without its id', async () => {
  for (const next of [[status('received'), status('reviewing')], [status('received')], []]) {
    await rolledBack(async (req) => {
      await makeTwo(req)
      await expect(save(req, next)).rejects.toThrow(/in_review/)
    })
  }
  await rolledBack(async (req) => {
    const { applicationStatuses } = await makeTwo(req)
    const renamed = applicationStatuses!.map((s) => ({ ...s, key: s.key === 'in_review' ? 'reviewing' : s.key }))
    await expect(payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses: renamed }, req })).rejects.toThrow(/in_review/)
  })
})

it('asking for only some fields back changes nothing about the rules of the status list, nor the version stored', async () => {
  for (const select of [{ applicationStatuses: { key: true, label: true } }, { companyName: true }, { applicationStatuses: false }, {}] as never[]) {
    const name = JSON.stringify(select)
    // "started" is one the code knows, so it may never turn round.
    await rolledBack(async (req) => {
      await save(req, [status('received'), status('started')])
      const turned = [status('received'), { ...status('started'), isClosing: true }]
      await expect(payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses: turned }, select, req }), name).rejects.toThrow(/started/)
    })
    await rolledBack(async (req) => {
      await makeTwo(req)
      await expect(payload.updateGlobal({ slug: 'site-settings', data: { applicationStatuses: [status('received')] }, select, req }), name).rejects.toThrow(/in_review/)
    })
    // A save that breaks no rule passes, and its version is whole.
    await rolledBack(async (req) => {
      await makeTwo(req)
      await payload.updateGlobal({ slug: 'site-settings', data: { companyName: 'Example Ltd' }, select, req })
      const { docs } = await payload.findGlobalVersions({ slug: 'site-settings', req, sort: '-createdAt', limit: 1 })
      expect(docs[0].version, name).toMatchObject({ companyName: 'Example Ltd', applicationStatuses: [{ key: 'received' }, { key: 'in_review' }] })
    })
  }
})

it('every global ignores `select` on a save', () => {
  for (const { slug, hooks } of payload.config.globals) expect(hooks?.beforeOperation?.[0], slug).toBe(wholeDoc)
})

it('restoring an old version cannot drop a key either', () =>
  rolledBack(async (req) => {
    await save(req, [status('received')])
    const { docs } = await payload.findGlobalVersions({ slug: 'site-settings', req })
    await makeTwo(req)
    await expect(payload.restoreGlobalVersion({ slug: 'site-settings', id: docs[0].id, req })).rejects.toThrow(/in_review/)
  }))

it('status keys and pillars are checked for shape and repeats', async () => {
  for (const bad of [[status('Received')], [status("x'; DROP TABLE users; --")], [status('')], [status('same'), status('same')]]) {
    await rolledBack(async (req) => {
      await expect(save(req, bad)).rejects.toThrow()
    })
  }
  await rolledBack(async (req) => {
    const pillars = [{ pillar: '1' as const, brandName: 'One' }, { pillar: '1' as const, brandName: 'Again' }]
    await expect(payload.updateGlobal({ slug: 'site-settings', data: { pillars }, req })).rejects.toThrow()
  })
})

it('a list that is not a list is refused with 400, not 500', async () => {
  const { fields } = payload.globals.config.find((g) => g.slug === 'site-settings')!
  for (const name of ['applicationStatuses', 'pillars', 'trainingTopics']) {
    // What the admin form passes for an empty list while someone is typing.
    const { validate } = fields.find((f) => 'name' in f && f.name === name) as { validate: (rows: unknown) => unknown }
    expect([validate(0), validate([]), validate(undefined)], name).toEqual([true, true, true])
    for (const value of [null, 7]) {
      await rolledBack(async (req) => {
        await expect(payload.updateGlobal({ slug: 'site-settings', data: { [name]: value } as never, req }), `${name} ${value}`).rejects.toMatchObject({ status: 400, data: { errors: [{ path: name }] } })
      })
    }
  }
  await rolledBack(async (req) => {
    const { trainingTopics } = await payload.updateGlobal({ slug: 'site-settings', data: { trainingTopics: [{ label: 5 }] } as never, req })
    expect(trainingTopics, 'a topic sent as a number is kept as text, not a 500').toMatchObject([{ label: '5' }])
  })
})

it('the very first save of the site settings holds the table: a second Admin waits though there is no row yet', () =>
  rolledBack(async (req) => {
    await makeTwo(req)
    const tx = await requireTx(req)
    // The save's own writes take a weaker lock, which two saves can hold at once.
    const { rows } = await tx.execute(`SELECT mode FROM pg_locks WHERE relation = 'site_settings'::regclass AND pid = pg_backend_pid() AND mode = 'ShareRowExclusiveLock' AND granted`)
    expect(rows).toHaveLength(1)
  }))

it('the company details start empty and the pillars keep their order', () =>
  rolledBack(async (req) => {
    expect((await payload.findGlobal({ slug: 'site-settings', req })).companyName ?? null).toBeNull()
    const pillars = (['1', '5', '4', '2', '3'] as const).map((pillar) => ({ pillar, brandName: `Pillar ${pillar}` }))
    await payload.updateGlobal({ slug: 'site-settings', data: { companyName: 'Example Ltd', pillars }, req })
    const site = await payload.findGlobal({ slug: 'site-settings', req })
    expect(site.companyName).toBe('Example Ltd')
    expect(site.pillars?.map((p) => p.pillar)).toEqual(['1', '5', '4', '2', '3'])
  }))
