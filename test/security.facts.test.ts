import { existsSync, readdirSync, rmSync } from 'node:fs'
import type { CollectionSlug, Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { MAX_IMAGE_BYTES } from '../src/collections/Media'
import { images } from './fakeImages'
import { type Doc, FACTS, account, admin, editor, graphql, makeRow, op, publish, rest, uid } from './facts.helpers'
import { newStaff, payloadInstance, staff } from './helpers'

let payload: Payload
beforeAll(async () => {
  payload = await payloadInstance()
})
afterAll(async () => {
  await payload.destroy()
  rmSync(process.env.MEDIA_DIR!, { recursive: true, force: true })
})

const CONTENT = [...FACTS, 'pages'] as const
const when = '2026-12-10T12:00:00.000Z'
const find = async (slug: string, user: unknown, more = {}) =>
  (await payload.find({ collection: slug as CollectionSlug, user, overrideAccess: false, ...more } as Parameters<typeof payload.find>[0])).docs as unknown as Doc[]
const canRead = async (slug: string, id: unknown, user: unknown, more = {}) =>
  (await find(slug, user, { where: { id: { equals: id } }, ...more })).length === 1
// Everyone who reads like the public.
const outsiders = () => [null, account('student'), account('company'), ...(['adviser', 'sales', 'builder', 'teacher', 'fineanswer'] as const).map((r) => staff(uid(), r))]
// Admin and Editor sessions that have not passed 2-step.
const noCode = () => [staff(uid(), 'admin', false), { ...staff(uid(), 'editor', false), hasTotp: true }]

describe.each(CONTENT)('%s: published rows only', (slug) => {
  let pub: Doc, draft: Doc
  beforeAll(async () => {
    const row = await makeRow(payload, slug)
    pub = await op(payload, 'create', slug, { ...row, _status: 'published' })
    draft = await op(payload, 'create', slug, await makeRow(payload, slug), { draft: true })
  })

  it('for every role that is not Admin or Editor', async () => {
    for (const user of outsiders())
      for (const more of [{}, { draft: true }]) {
        const who = `${JSON.stringify(user)} ${JSON.stringify(more)}`
        expect(await canRead(slug, pub.id, user, more), who).toBe(true)
        expect(await canRead(slug, draft.id, user, more), who).toBe(false)
      }
    for (const user of [admin(), editor()]) expect(await canRead(slug, draft.id, user)).toBe(true)
  })

  it('staff without 2-step get nothing, drafts included', async () => {
    for (const user of noCode()) await expect(find(slug, user, { draft: true })).rejects.toThrow(/not allowed/)
  })

  it('over REST', async () => {
    expect((await rest('GET', `${slug}/${pub.id}`)).status).toBe(200)
    for (const q of ['', '?draft=true', '?depth=2&draft=true']) expect((await rest('GET', `${slug}/${draft.id}${q}`)).status, q).toBe(404)
    for (const q of [
      `where[id][equals]=${draft.id}`,
      `draft=true&where[id][equals]=${draft.id}`,
      'where[_status][equals]=draft',
      `where[or][0][_status][equals]=draft&where[or][1][id][equals]=${draft.id}&draft=true&limit=100`,
    ]) {
      const res = await rest('GET', `${slug}?depth=0&${q}`)
      expect(res.text, q).not.toContain(draft.id)
    }
    expect((await rest('GET', `${slug}/count?where[id][equals]=${draft.id}`)).json().totalDocs).toBe(0)
  })

  it('old versions and writes are refused', async () => {
    const { docs } = await payload.findVersions({ collection: slug as 'partners', where: { parent: { equals: pub.id } } })
    for (const path of [`${slug}/versions`, `${slug}/versions/${docs[0].id}`]) expect((await rest('GET', path)).status, path).toBe(403)
    expect((await rest('POST', `${slug}/versions/${docs[0].id}`)).status).toBe(403)
    expect((await rest('POST', slug, { _status: 'published' })).status).toBe(403)
    expect((await rest('PATCH', `${slug}/${pub.id}`, { _status: 'draft' })).status).toBe(403)
    expect((await rest('PATCH', `${slug}?where[id][exists]=true`, { _status: 'draft' })).status).toBe(403)
    expect((await rest('DELETE', `${slug}/${pub.id}`)).status).toBe(403)
    for (const user of outsiders().slice(1)) {
      await expect(op(payload, 'update', slug, { _status: 'draft' }, { id: pub.id, user, overrideAccess: false })).rejects.toThrow(/not allowed/)
      await expect(payload.findVersions({ collection: slug as 'partners', user, overrideAccess: false } as never)).rejects.toThrow(/not allowed/)
    }
  })

  it('a newer draft of a published row stays hidden', async () => {
    const field = { partners: 'name', campuses: 'city', courses: 'subject', offerings: 'sourceUrl', 'cost-figures': 'area', essentials: 'provider' }[slug as string] ?? 'title'
    const next = field === 'sourceUrl' ? 'https://unreleased.test.invalid' : 'UNRELEASED'
    await op(payload, 'update', slug, { [field]: next }, { id: pub.id, draft: true })
    for (const q of ['', '?draft=true']) expect((await rest('GET', `${slug}/${pub.id}${q}`)).text).not.toMatch(/unreleased/i)
    expect((await rest('GET', `${slug}?draft=true&where[${field}][equals]=${encodeURIComponent(next)}`)).json().docs).toEqual([])
    expect(JSON.stringify(await find(slug, editor(), { draft: true, where: { id: { equals: pub.id } } }))).toMatch(/unreleased/i)
  })
})

it('GraphQL shows the public the same rows', async () => {
  const draft = await op(payload, 'create', 'partners', { name: 'GQLDRAFT' }, { draft: true })
  const p = await publish(payload, 'partners')
  const res = await graphql(`{ Partners(draft: true, where: { id: { in: ["${draft.id}", "${p.id}"] } }) { docs { id name } } }`)
  expect(res).toContain(p.id)
  expect(res).not.toContain(draft.id)
  expect(await graphql(`{ Partner(id: "${draft.id}", draft: true) { name } }`)).not.toContain('GQLDRAFT')
  expect(await graphql(`{ Partner(id: "${p.id}") { agreementNote logoPermissionOn } }`)).not.toMatch(/SECRET-NOTE|2026-01-05/)
  expect(await graphql(`{ Partners(where: { agreementNote: { like: "SECRET" } }) { totalDocs } }`)).toContain('errors')
  expect(await graphql('{ versionsPartners { docs { id } } }')).toMatch(/not allowed/)
})

describe('archiving', () => {
  it('an archived partner leaves with its campuses, courses, offerings and scholarships', async () => {
    const o = await publish(payload, 'offerings')
    const course = (await payload.findByID({ collection: 'courses', id: o.course as string, depth: 0 })) as unknown as Doc
    const partner = course.partner as string
    const s = await publish(payload, 'scholarships', { partner })
    const government = await publish(payload, 'scholarships', { giver: 'government', partner: null })
    const rows = [['partners', partner], ['campuses', o.campus], ['courses', course.id], ['offerings', o.id], ['scholarships', s.id]] as const
    const seen = async (user: unknown, more = {}) => Promise.all(rows.map(([slug, id]) => canRead(slug, id, user, more)))
    const all = (v: boolean) => rows.map(() => v)

    expect(await seen(null)).toEqual(all(true))
    await op(payload, 'update', 'partners', { archivedAt: when }, { id: partner })
    for (const user of outsiders()) for (const more of [{}, { draft: true }]) expect(await seen(user, more)).toEqual(all(false))
    expect(await seen(editor())).toEqual(all(true))
    expect(await canRead('scholarships', government.id, null)).toBe(true)
    for (const [slug, id] of rows) expect((await rest('GET', `${slug}/${id}?draft=true`)).status, slug).toBe(404)

    await op(payload, 'update', 'partners', { archivedAt: null }, { id: partner })
    expect(await seen(null)).toEqual(all(true))
    // Unpublishing the partner hides the same rows.
    await op(payload, 'update', 'partners', { _status: 'draft' }, { id: partner })
    expect(await seen(null)).toEqual(all(false))
  })

  it('an archived course leaves with its offerings, and the campus stays', async () => {
    const o = await publish(payload, 'offerings')
    await op(payload, 'update', 'courses', { archivedAt: when }, { id: o.course as string })
    for (const more of [{}, { draft: true }]) {
      expect(await canRead('courses', o.course, null, more)).toBe(false)
      expect(await canRead('offerings', o.id, null, more)).toBe(false)
    }
    expect(await canRead('campuses', o.campus, null)).toBe(true)
  })
})

describe('internal fields', () => {
  const SECRET = /SECRET-NOTE|2026-01-05|agreementNote|logoPermissionOn/

  it('never reach anyone but Admin and Editor, at any depth', async () => {
    const o = await publish(payload, 'offerings')
    const course = (await payload.findByID({ collection: 'courses', id: o.course as string, depth: 0 })) as unknown as Doc
    for (const user of outsiders()) {
      for (const more of [{}, { draft: true }, { select: { agreementNote: true, logoPermissionOn: true } }])
        expect(JSON.stringify(await find('partners', user, { where: { id: { equals: course.partner } }, ...more }))).not.toMatch(SECRET)
      const deep = JSON.stringify(await find('offerings', user, { where: { id: { equals: o.id } }, depth: 5 }))
      expect(deep).toContain('"website"') // the partner really was populated
      expect(deep).not.toMatch(SECRET)
    }
    for (const path of [`offerings/${o.id}?depth=2&draft=true`, `courses/${course.id}?populate[partners][agreementNote]=true`, `partners/${course.partner}?select[agreementNote]=true&showHiddenFields=true`]) {
      const res = await rest('GET', path)
      expect(res.status, path).toBe(200)
      expect(res.text, path).not.toMatch(SECRET)
    }
    for (const user of [admin(), editor()]) expect(JSON.stringify(await find('offerings', user, { where: { id: { equals: o.id } }, depth: 5 }))).toMatch(SECRET)
  })

  it('cannot be guessed through filters or sorting', async () => {
    const o = await publish(payload, 'offerings')
    const prefixes = { partners: '', courses: 'partner.', campuses: 'partner.', scholarships: 'partner.', offerings: 'course.partner.' }
    for (const [slug, prefix] of Object.entries(prefixes))
      for (const path of [`${prefix}agreementNote`, `${prefix}logoPermissionOn`, `${prefix}agreementNote`.replaceAll('.', '__')])
        for (const q of [
          `where[${path}][exists]=true`,
          `where[or][0][and][0][${path}][exists]=true`,
          `sort=${path}`,
          `sort=-${path}`,
          `draft=true&where[${path}][exists]=true`,
          `draft=true&sort=${path}`,
        ])
          expect((await rest('GET', `${slug}?${q}`)).status, `${slug}?${q}`).toBe(400)
    expect((await rest('GET', 'partners/count?where[agreementNote][like]=SECRET')).status).toBe(400)
    for (const user of outsiders()) await expect(find('partners', user, { where: { agreementNote: { like: 'SECRET' } } })).rejects.toThrow(/cannot be queried/)
    expect((await rest('GET', `offerings?where[id][equals]=${o.id}&where[course.title][exists]=true`)).json().totalDocs).toBe(1)
  })

  it('cannot be listed as distinct values, nor can hidden rows', async () => {
    const secret = `HIDDEN-${uid()}`
    await op(payload, 'create', 'partners', { name: secret }, { draft: true })
    const gone = await publish(payload, 'partners', { name: secret, archivedAt: when })
    const distinct = (collection: string, field: string, user: unknown, where?: unknown) =>
      payload.findDistinct({ collection, field, user, where, limit: 0, overrideAccess: false } as unknown as Parameters<typeof payload.findDistinct>[0])
    await publish(payload, 'courses')
    for (const user of outsiders()) {
      for (const [collection, field] of [['partners', 'agreementNote'], ['partners', 'logoPermissionOn'], ['courses', 'partner.agreementNote'], ['media', 'uploadedBy']]) {
        const out = await distinct(collection, field, user).then((r) => JSON.stringify(r.values), () => 'refused')
        expect(out, `${collection} ${field} ${JSON.stringify(user)}`).toMatch(/^(refused|\[\])$/)
      }
      expect(JSON.stringify(await distinct('partners', 'name', user))).not.toContain(secret)
      expect(JSON.stringify(await distinct('partners', 'slug', user))).not.toContain(gone.slug)
    }
    expect(JSON.stringify(await distinct('partners', 'agreementNote', editor()))).toContain('SECRET-NOTE')
  })

  it('a visitor filter or sort that crosses two links is refused, even on public fields', async () => {
    for (const q of ['where[course.partner.name][exists]=true', 'where[or][0][and][0][course__partner__name][exists]=true', 'sort=id,-course.partner.name'])
      expect((await rest('GET', `offerings?${q}`)).json().errors[0].message, q).toBe('Filters can follow one link at most.')
    expect(await graphql('{ Offerings(where: { course__partner__name: { exists: true } }) { totalDocs } }')).toContain('errors')
    await expect(find('offerings', editor(), { where: { 'course.partner.name': { exists: true } }, limit: 1 })).resolves.toBeDefined()
    // A value that looks like a path is only a value.
    expect((await rest('GET', 'partners?where[website][equals]=https://a.b.c.ie/x__y__z')).status).toBe(200)
  })

  it('a filter through a link does not reveal an unpublished row', async () => {
    const row = await makeRow(payload, 'offerings')
    const { partner } = await payload.findByID({ collection: 'courses', id: row.course as string, depth: 0 })
    const shared = await op(payload, 'create', 'campuses', { ...(await makeRow(payload, 'campuses')), partner, name: 'HiddenCampus' }, { draft: true })
    const o = await publish(payload, 'offerings', { ...row, campus: shared.id })
    expect((await rest('GET', `offerings?where[id][equals]=${o.id}&where[campus.name][equals]=HiddenCampus`)).text).not.toContain(o.id)
    const res = await rest('GET', `offerings/${o.id}?depth=2&draft=true`)
    expect(res.status).toBe(200)
    expect(res.text).not.toContain('HiddenCampus')
  })
})

it('short links are for Admin and Editor only', async () => {
  const link = await op(payload, 'create', 'short-links', { slug: `s-${uid()}`, targetUrl: 'https://target.test.invalid' })
  const e = await publish(payload, 'essentials', { shortLink: link.id })
  for (const user of [...outsiders(), ...noCode()]) await expect(find('short-links', user)).rejects.toThrow(/not allowed/)
  expect((await rest('GET', 'short-links')).status).toBe(403)
  expect((await rest('GET', `essentials/${e.id}?depth=2`)).text).not.toContain('target.test.invalid')
  expect((await rest('GET', 'essentials?where[shortLink.targetUrl][exists]=true')).status).toBe(400)
})

describe('media', () => {
  const png = () => sharp({ create: { width: 8, height: 8, channels: 3, background: '#fff' } }).png().toBuffer()
  const upload = (data: Buffer, name: string, mimetype: string, user: unknown = editor(), extra = {}) =>
    op(payload, 'create', 'media', { alt: 'Logo', ...extra }, { user, overrideAccess: false, file: { data, name, mimetype, size: data.length } })
  // On the disk and in the bucket: images go to the bucket (test/fakeImages.ts), and nothing may be left on the disk.
  const stored = () => (existsSync(process.env.MEDIA_DIR!) ? readdirSync(process.env.MEDIA_DIR!).length : 0) + images.size

  it('an uploaded image is public once it is the logo of a public partner, its uploader is not', async () => {
    const me = await newStaff(payload, 'editor')
    const m = await upload(await png(), 'logo.png', 'image/png', staff(me.id, 'editor'), { uploadedBy: uid() })
    expect(m.uploadedBy).toBe(me.id) // from the session, not the request
    expect((await rest('GET', `media/file/${m.filename}`)).status).toBe(404)
    await publish(payload, 'partners', { logo: m.id })
    const file = await rest('GET', `media/file/${m.filename}`)
    expect(file.status).toBe(200)
    const res = await rest('GET', `media/${m.id}?depth=2`)
    expect(res.json().mimeType).toBe('image/png')
    expect(res.text).not.toMatch(new RegExp(`uploadedBy|${me.id}|${me.email}`))
    for (const q of ['where[uploadedBy][exists]=true', 'where[uploadedBy.email][exists]=true', 'sort=uploadedBy.email']) expect((await rest('GET', `media?${q}`)).status, q).toBe(400)
    expect((await rest('GET', 'partners?where[logo.uploadedBy.email][exists]=true')).status).toBe(400)
    // Pointing the row at another file does nothing.
    await op(payload, 'update', 'media', { filename: '../../.env', url: '/etc/passwd' }, { id: m.id, user: editor(), overrideAccess: false }).catch(() => undefined)
    expect((await payload.findByID({ collection: 'media', id: m.id })).filename).toBe(m.filename)
  })

  it('only Admin and Editor upload', async () => {
    const img = await png()
    for (const user of [...outsiders(), ...noCode()]) await expect(upload(img, 'a.png', 'image/png', user)).rejects.toThrow(/not allowed/)
    const form = new FormData()
    form.set('_payload', JSON.stringify({ alt: 'x' }))
    form.set('file', new File([new Uint8Array(img)], 'a.png', { type: 'image/png' }))
    expect((await rest('POST', 'media', form)).status).toBe(403)
    expect((await rest('GET', 'media/paste-url?src=http://127.0.0.1/x')).status).toBeGreaterThanOrEqual(400)
  })

  it('refuses anything that is not a PNG, JPEG or WebP, whatever it claims to be', async () => {
    const before = stored()
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
    const html = Buffer.from('<!doctype html><script>alert(1)</script>')
    const pdf = Buffer.from('%PDF-1.4\n%%EOF')
    for (const [data, name, type] of [
      [svg, 'a.svg', 'image/svg+xml'],
      [svg, 'a.png', 'image/png'],
      [html, 'a.html', 'text/html'],
      [html, 'a.html', 'image/png'],
      [html, 'a.png', 'image/png'],
      [pdf, 'a.png', 'image/png'],
    ] as const)
      await expect(upload(data, name, type), `${name} ${type}`).rejects.toThrow()
    expect(stored()).toBe(before)
  })

  it('refuses a file over the limit', async () => {
    const before = stored()
    await expect(upload(Buffer.concat([await png(), Buffer.alloc(MAX_IMAGE_BYTES)]), 'big.png', 'image/png')).rejects.toThrow(/4 MB/)
    expect(stored()).toBe(before)
  })
})
