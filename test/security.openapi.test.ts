import SwaggerParser from '@apidevtools/swagger-parser'
import { buildConfig, type CollectionConfig, type Endpoint, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import spec from '../openapi.json'
import { signedIn } from './accountItems.helpers'
import { PASSWORD, api, fakeMail, newEmail, settle, tokenIn, waiting } from './accounts.helpers'
import { ANSWERS } from './applications.helpers'
import { publish } from './facts.helpers'
import { newStaff, payloadInstance } from './helpers'
import { operations, schemaErrors } from './openapi'
import { newSlot } from './portal.helpers'

vi.mock('next/server', async (original) => ({
  ...(await original<object>()),
  after: (work: () => Promise<unknown>) => void waiting.push(work),
}))

let payload: Payload
let mail: ReturnType<typeof fakeMail>
beforeAll(async () => {
  payload = await payloadInstance()
  mail = fakeMail(payload)
  payload.logger.level = 'silent'
  vi.stubEnv('VERCEL', '1') // so each call comes from its own address and meets no form limit
})
afterAll(async () => {
  vi.unstubAllEnvs()
  await payload.destroy()
})
beforeEach(() => {
  mail.length = 0
  waiting.length = 0
})

const bodySchema = (path: string) => {
  const { operation } = operations.find((o) => o.path === path && o.operation.requestBody)!
  if (operation.operationId === 'createDocument') return {} // a form, with no JSON body
  return operation.requestBody!.content['application/json'].schema
}
// Exactly the fields openapi.json calls required, with its own examples where the test gives no value.
const requiredBody = (path: string, live: Record<string, unknown> = {}) => {
  const { required = [], properties = {} } = bodySchema(path)
  return { ...Object.fromEntries(required.map((name) => [name, properties[name].examples?.[0]])), ...live }
}

it('is valid OpenAPI 3.1', async () => {
  await SwaggerParser.validate(structuredClone(spec) as never, { resolve: { external: false } })
})

describe('the file and the code list the same endpoints', () => {
  // Payload mixes its own routes into the same lists. Its handlers are shared objects, so the ones in a bare config are its own.
  const ours = async () => {
    const collections: CollectionConfig[] = [
      { slug: 'plain', fields: [] },
      { slug: 'login', auth: true, fields: [] },
      { slug: 'files', upload: true, fields: [] },
    ]
    const bare = await buildConfig({ secret: 'fake', db: payload.config.db, collections, globals: [{ slug: 'settings', fields: [] }] })
    const lists = (config: typeof payload.config) => [
      { at: '', endpoints: config.endpoints },
      ...config.collections.map((c) => ({ at: `/${c.slug}`, endpoints: c.endpoints || [] })),
      ...config.globals.map((g) => ({ at: `/globals/${g.slug}`, endpoints: g.endpoints || [] })),
    ]
    const payloads = new Set<Endpoint['handler']>(lists(bare).flatMap((l) => l.endpoints.map((e) => e.handler)))
    const name = (at: string, e: Endpoint) => `${e.method} ${at}${e.path.replace(/:(\w+)/g, '{$1}').replace(/\/$/, '')}`
    const all = lists(payload.config).flatMap(({ at, endpoints }) => endpoints.map((e) => ({ name: name(at, e), own: !payloads.has(e.handler) })))
    return { all: all.map((e) => e.name), own: all.filter((e) => e.own).map((e) => e.name) }
  }
  const documented = operations.map((o) => `${o.method} ${o.path}`)
  // Ours by the test above, and left out of the file on purpose.
  const LEFT_OUT = [
    'post /accounts/first-register', // closed, always 404
    'post /accounts/verify/{id}', // closed, always 404
    'post /remove-totp', // payload-totp
    'post /setup-totp',
    'post /verify-totp',
    'get /payload-jobs/handle-schedules', // Payload's queue, only for Vercel Schedules
    'get /payload-jobs/run',
  ]

  it('every endpoint of ours is in openapi.json, and nothing in it is missing from the code', async () => {
    const { all, own } = await ours()
    const unlisted = own.filter((e) => !documented.includes(e) && !e.includes(' /payload-preferences')) // Payload's, wrapped in payload.config.ts
    expect(unlisted.sort()).toEqual(LEFT_OUT.sort())
    expect(documented.filter((e) => !all.includes(e))).toEqual([])
  })

  it('the job names are the real ones', () => {
    const [{ schema }] = spec.paths['/jobs/{task}'].post.parameters
    expect([...schema.enum].sort()).toEqual(payload.config.jobs.tasks!.map((t) => t.slug).filter((slug) => slug !== 'send-email').sort()) // nobody starts that one by hand
  })
})

describe('security', () => {
  const PUBLIC = ['acceptCompanyInvite', 'confirmEmail', 'confirmEmailChange', 'confirmSignup', 'forgotPassword', 'goToPartner', 'requestQuote', 'resendConfirmation', 'resetPassword', 'searchSite', 'signIn', 'signUp', 'staffForgotPassword', 'subscribeNotify', 'unsubscribeSignup']

  it('only these need no login', () => {
    const open = operations.filter(({ operation }) => !(operation as unknown as { security: unknown[] }).security.length)
    expect(open.map((o) => o.operation.operationId).sort()).toEqual(PUBLIC)
  })

  it('every other one refuses a visitor', async () => {
    for (const { method, path, operation } of operations) {
      if ([...PUBLIC, 'whoAmI'].includes(operation.operationId)) continue
      const url = path.replace('{id}', crypto.randomUUID()).replace('{task}', 'clear-old-logs')
      const { status } = await api(method.toUpperCase(), url, operation.requestBody ? requiredBody(path) : undefined)
      expect([401, 403, ...(operation.operationId === 'signOut' ? [400] : [])], operation.operationId).toContain(status)
    }
  })

  it('no secret has a place in an answer', () => {
    const { Account, Application, ApplicationAnswers, Error, Message, PersonExport, PersonFound, StaffPersonExport } = spec.components.schemas
    for (const schema of [PersonFound, StaffPersonExport, StaffPersonExport.properties.account.anyOf[0], StaffPersonExport.properties.caseRecords, StaffPersonExport.properties.companyInvites.items, Account, Application, ApplicationAnswers, Error, Message, PersonExport, PersonExport.properties.account, PersonExport.properties.applications.items, PersonExport.properties.consultations.items, PersonExport.properties.messages, PersonExport.properties.messages.properties.newest.items]) expect(schema.additionalProperties).toBe(false)
    expect(Object.keys({ ...Account.properties, ...PersonExport.properties.account.properties }).filter((k) => /password|token|hash|salt|secret|attempts|lock/i.test(k))).toEqual([
      'passwordResetRequestedAt', // a date
    ])
  })
})

describe('bodies', () => {
  // Payload's own routes read the body another way.
  const PAYLOADS = ['signIn', 'resetPassword', 'updateAccount', 'createDocument', 'documentUploadLink', // the last also takes text/plain: Payload's admin sends it so
    'staffForgotPassword'] // ours, but it also takes the form of Payload's admin screen: test/security.staffForgot.test.ts

  it('every endpoint of ours that takes a body takes only a JSON object', async () => {
    const { cookie } = await signedIn(payload)
    for (const { path, operation } of operations.filter((o) => o.operation.requestBody && !PAYLOADS.includes(o.operation.operationId))) {
      expect((await api('POST', path, '{}', { cookie, headers: { 'content-type': 'text/plain' } })).status, path).toBe(415)
      for (const bad of ['[]', '{', 'null']) expect((await api('POST', path, bad, { cookie })).status, `${path} ${bad}`).toBe(400)
      expect(Object.keys(operation.responses), path).toEqual(expect.arrayContaining(['400', '415']))
    }
  })

  // Sends what the file calls required and nothing more, through a whole student's life. Before that, the same body
  // with each field taken out must be refused.
  it('what openapi.json calls required is enough, and each field is needed', async () => {
    const email = newEmail()
    const next = newEmail()
    const changed = 'another-fake-password-2'
    let cookie = ''
    const call = async (path: string, live: Record<string, unknown>) => {
      const body = requiredBody(path, live)
      expect(schemaErrors(['paths', path, 'post', 'requestBody', 'content', 'application/json', 'schema'], body), path).toBeNull()
      for (const left of Object.keys(body)) {
        const { status } = await api('POST', path, { ...body, [left]: undefined }, { cookie })
        expect([400, 401, 403], `${path} without ${left}`).toContain(status)
      }
      const res = await api('POST', path, body, { cookie })
      expect(res.status, `${path} ${res.text}`).toBe(200)
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie
      await settle()
    }
    const linkTo = (address: string) => tokenIn(mail.findLast((m) => m.to === address && m.html.includes('token=')))

    await call('/accounts/sign-up', { email, password: PASSWORD })
    await call('/accounts/resend-confirmation', { email })
    await call('/accounts/confirm', { token: linkTo(email), password: PASSWORD })
    await call('/accounts/login', { email, password: PASSWORD })
    const course = (await publish(payload, 'courses')).id
    for (const path of ['/saved-items/save', '/saved-items/unsave']) await call(path, { course })
    const intakes = [(await publish(payload, 'offerings')).id, (await publish(payload, 'offerings')).id]
    for (const offering of intakes) await call('/applications/start', { offering })
    const [keep, drop] = (await api('GET', '/applications', undefined, { cookie })).json.docs.map((d: { id: string }) => d.id)
    const onOne = async (id: string, what: string, body: object) => {
      const key = `/applications/{id}/${what}`
      expect(schemaErrors(['paths', key, 'post', 'requestBody', 'content', 'application/json', 'schema'], body), key).toBeNull()
      expect((await api('POST', key.replace('{id}', id), body, { cookie })).status, key).toBe(200)
      await settle()
    }
    expect(Object.keys(spec.components.schemas.ApplicationAnswers.properties)).toEqual([...Object.keys(ANSWERS), 'note'])
    await onOne(keep, 'answers', { answers: spec.components.schemas.ApplicationAnswers.examples[0] })
    await onOne(keep, 'send', {})
    await onOne(drop, 'delete', {})
    expect((await api('GET', '/applications/statuses', undefined, { cookie })).status).toBe(200)
    const adviser = await newStaff(payload, 'adviser')
    const slot = await newSlot(payload, adviser.id)
    for (const path of ['/consultation-slots/book', '/consultation-slots/cancel']) await call(path, { slot })
    await call('/messages/send', {})
    await call('/messages/read', { upTo: (await api('GET', '/messages/mine', undefined, { cookie })).json.messages[0].id })
    await call('/accounts/change-password', { currentPassword: PASSWORD, newPassword: changed })
    await call('/accounts/change-email', { email: next, currentPassword: changed })
    await call('/accounts/confirm-email-change', { token: linkTo(next), password: changed })
    await call('/accounts/forgot-password', { email: next })
    await call('/accounts/reset-password', { token: linkTo(next), password: PASSWORD })
    const { user } = (await api('GET', '/accounts/me', undefined, { cookie })).json
    expect((await api('PATCH', `/accounts/${user.id}`, { name: '' }, { cookie })).status).toBe(400)
    expect((await api('PATCH', `/accounts/${user.id}`, {}, { cookie })).status).toBe(200)
    await call('/accounts/export', { currentPassword: PASSWORD })
    await call('/accounts/delete', { currentPassword: PASSWORD })
    expect((await api('POST', '/accounts/logout')).status).toBe(400)
  })
})
