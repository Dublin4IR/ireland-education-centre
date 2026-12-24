import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { account, editor, link, makeRow, op, publish, rest, rich } from './facts.helpers'
import { payloadInstance } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(() => payload.destroy())

const FIELDS = [['guide-pages', 'body'], ['pages', 'body'], ['visa-steps', 'text']] as const
const save = async (slug: string, field: string, value: unknown) =>
  op(payload, 'create', slug, { ...(await makeRow(payload, slug)), [field]: value, _status: 'published' }, { user: editor(), overrideAccess: false })

it.each(FIELDS)('%s.%s: an Editor can publish safe links', async (slug, field) => {
  for (const url of ['https://example.test/a?b=1', 'mailto:hello@example.test', 'tel:+353-1-000', '/guide/visa', '#costs']) {
    const doc = await save(slug, field, rich(link({ linkType: 'custom', url })))
    expect(JSON.stringify(doc[field]), url).toContain(JSON.stringify(url))
  }
})

it.each(FIELDS)('%s.%s: a link that could run code or leave by a trick is refused', async (slug, field) => {
  const bad = ['javascript:alert(1)', ' javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', 'data:text/html,x', 'http://example.test', '//evil.test', '/\\evil.test', '']
  for (const type of ['link', 'autolink'])
    for (const url of bad) await expect(save(slug, field, rich(link({ linkType: 'custom', url }, type))), `${type} ${url}`).rejects.toThrow(/invalid/i)
})

it('a text with no words cannot be published', async () => {
  await expect(save('guide-pages', 'body', { root: { type: 'root', children: [] } })).rejects.toThrow(/invalid/i)
})

it('a link to a page shows visitors the published one and never the draft', async () => {
  const secret = 'UNFINISHED-TITLE'
  const draft = await op(payload, 'create', 'pages', { ...(await makeRow(payload, 'pages')), title: secret }, { draft: true })
  const live = await publish(payload, 'pages', { title: 'LIVE-TITLE' })
  const to = (id: string) => link({ linkType: 'internal', doc: { relationTo: 'pages', value: id } })
  const guide = await publish(payload, 'guide-pages', { body: rich(to(draft.id), to(live.id)) })
  for (const q of ['', '?depth=2', '?depth=2&draft=true']) {
    const res = await rest('GET', `guide-pages/${guide.id}${q}`)
    expect(res.status).toBe(200)
    expect(res.text, q).toContain('LIVE-TITLE')
    expect(res.text, q).not.toContain(secret)
  }
  const asStudent = await payload.findByID({ collection: 'guide-pages', id: guide.id, depth: 5, user: account('student') as never, overrideAccess: false })
  expect(JSON.stringify(asStudent)).not.toContain(secret)
})
