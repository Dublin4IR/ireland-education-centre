import { randomBytes } from 'node:crypto'
import { sql } from '@payloadcms/db-postgres'
import type { CollectionAfterChangeHook, Where } from 'payload'
import { requireTx } from '../db/tables'

// Every published course gets its counted link (/go/<slug>, src/site/go.ts), in the transaction of the publish itself: no link,
// no publish. A link that is there, made here or by hand, is left alone.
export const countedLink: CollectionAfterChangeHook = async ({ data, doc, req }) => {
  if (data._status === 'draft') return doc // also a draft over a live course, whose stored row stays published
  // The stored row decides, never `doc`: the caller's ?select= trims it (and `data` too when an old version is put back).
  // Two saves of one course at the same moment wait here for each other, so the second sees the link of the first.
  const { rows } = await (await requireTx(req)).execute(sql`SELECT _status, slug, official_url FROM courses WHERE id = ${doc.id} FOR NO KEY UPDATE`)
  const course = rows[0] as { _status: string; slug: string; official_url: string }
  if (course._status !== 'published') return doc
  const where: Where = { and: [{ course: { equals: doc.id } }, { kind: { equals: 'partner_course' } }] }
  if ((await req.payload.count({ collection: 'short-links', where, overrideAccess: true, req })).totalDocs) return doc
  await req.payload.create({
    collection: 'short-links',
    data: {
      // The random end keeps it free without looking: colleges share course names. Cut short because /go/ takes 100 characters.
      slug: `${course.slug.slice(0, 80).replace(/-$/, '')}-${randomBytes(4).toString('hex')}`,
      targetUrl: course.official_url,
      kind: 'partner_course',
      urlTag: 'utm_source=irelandeducation.ie&utm_medium=referral&utm_campaign=courses', // Google Analytics lists a visit under Referral only with this medium (D-286)
      course: doc.id,
    },
    depth: 0,
    overrideAccess: true,
    req,
  })
  return doc
}
