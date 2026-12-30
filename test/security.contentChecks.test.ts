import type { Payload } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { staffBrowser } from './applications.helpers'
import { link, makeRow, op, publish, rest, rich, uid } from './facts.helpers'
import { payloadInstance } from './helpers'
import { Browser } from './http'

vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

let payload: Payload
let intake: Record<string, unknown> & { id: string; course: string; campus: string }
beforeAll(async () => {
  payload = await payloadInstance()
  payload.logger.level = 'silent'
  intake = (await publish(payload, 'offerings')) as typeof intake
})
afterAll(() => payload.destroy())

it('who may not write learns nothing from the new checks: the answer is the same for a clash and for none', async () => {
  const other = (await publish(payload, 'campuses')).id
  const visitor = new Browser()
  const people = [visitor, ...(await Promise.all((['adviser', 'sales', 'builder'] as const).map((role) => staffBrowser(payload, role))))]
  for (const who of people) {
    const twice = { ...(await makeRow(payload, 'offerings')), course: intake.course, campus: intake.campus }
    const answers = await Promise.all([twice, { ...twice, campus: other }, { ...twice, intakeMonth: 2 }].map((data) => who.send('POST', '/offerings', data)))
    for (const { status, body } of answers) {
      expect(status).toBe(403)
      expect(body).toEqual(answers[0].body)
    }
    expect((await who.send('PATCH', `/courses/${intake.course}`, { partner: uid() })).status).toBe(403)
  }
})

it('visitors and other staff do not get the name for the choice lists, and a filter on it finds a visitor no draft', async () => {
  const draftCollege = (await op(payload, 'create', 'partners', { name: 'UNFINISHED-COLLEGE' }, { draft: true })).id
  await op(payload, 'create', 'campuses', { name: 'Hidden', partner: draftCollege }, { draft: true })
  for (const slug of ['courses', 'campuses'])
    for (const query of ['', '?select[label]=true', '?draft=true&select[label]=true&limit=100']) {
      const res = await rest('GET', `${slug}${query}`)
      expect(res.status).toBe(200)
      expect(res.text).not.toContain('"label"')
      expect(res.text).not.toContain('UNFINISHED')
      const adviser = await (await staffBrowser(payload, 'adviser')).send('GET', `/${slug}${query}`)
      expect(JSON.stringify(adviser.body)).not.toMatch(/"label"|UNFINISHED/)
    }
  for (const word of ['Hidden', 'UNFINISHED']) expect((await rest('GET', `campuses?draft=true&where[label][like]=${word}`)).json().docs).toEqual([])
})

it('the name cannot be written', async () => {
  const editor = await staffBrowser(payload, 'editor')
  const { status, body } = await editor.send('PATCH', `/campuses/${intake.campus}?select[label]=true`, { label: 'FORGED' })
  expect(status).toBe(200)
  expect(JSON.stringify(body)).not.toContain('FORGED')
})

it('odd values are refused, never a server error, and nothing is stored', async () => {
  const editor = await staffBrowser(payload, 'editor')
  const good = await makeRow(payload, 'offerings')
  const count = async () => (await payload.count({ collection: 'offerings' })).totalDocs
  const before = await count()
  for (const odd of ["' OR 1=1 --", { equals: 1 }, [intake.campus], 7.5, true, 'x'.repeat(5000)])
    for (const field of ['course', 'campus', 'intakeYear', 'intakeMonth']) {
      const { status } = await editor.send('POST', '/offerings', { ...good, [field]: odd, _status: 'published' })
      expect(status, `${field} ${JSON.stringify(odd).slice(0, 40)}`).toBe(400)
    }
  for (const [slug, field] of [['campuses', 'name'], ['courses', 'slug']])
    expect((await editor.send('POST', `/${slug}`, { ...(await makeRow(payload, slug)), [field]: "x' OR '1'='1", _status: 'published' })).status).toBe(slug === 'campuses' ? 201 : 400)
  expect(await count()).toBe(before)
})

it('a hostile link comes back as plain text, cut to a readable length', async () => {
  const editor = await staffBrowser(payload, 'editor')
  const url = `javascript:alert("<img src=x onerror=alert(1)>")${'x'.repeat(5000)}`
  const { status, body } = await editor.send('POST', '/pages', { ...(await makeRow(payload, 'pages')), body: rich(link({ linkType: 'custom', url })), _status: 'published' })
  expect(status).toBe(400)
  const { message } = body.errors[0].data.errors[0]
  expect(message).toContain('javascript:alert(')
  expect(message.length).toBeLessThan(600)
})

it('a malformed rich text is refused, not a crash', async () => {
  const editor = await staffBrowser(payload, 'editor')
  for (const body of [{ root: { children: [{ type: 'link' }] } }, { root: { children: [{ type: 'link', fields: null, children: 'x' }, { type: 'link', fields: { url: 7 } }] } }])
    expect((await editor.send('POST', '/pages', { ...(await makeRow(payload, 'pages')), body, _status: 'published' })).status, JSON.stringify(body)).toBe(400)
})
