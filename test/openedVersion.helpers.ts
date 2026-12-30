import type { Payload } from 'payload'
import { q } from './companies.helpers'
import { FACTS, makeRow, op, uid } from './facts.helpers'
import type { Browser } from './http'
import { png } from './images.helpers'

// What the staff form does (F3): it is opened with the newest version of a row, and every save sends the `updatedAt` it was
// opened with as `openedVersion` in the body, next to the fields. A global nobody has saved yet has none: then "none".
export const CONTENT = [...FACTS, 'pages', 'short-links'] as const
export const BY_HAND = ['media', 'quote-requests', 'companies'] as const
export const GLOBALS = ['site-settings', 'retention-settings'] as const
type Slug = (typeof CONTENT)[number] | (typeof BY_HAND)[number]
export type Place = { path: string; table: string; field: string; id: string | null }

export const WORDS = [/changed since you opened it, by a colleague or by your own last save/i, /nothing was saved/i, /copy/i, /reload/i]

const DRAFTS = new Set<string>([...FACTS, 'pages'])
export const newRow = async (payload: Payload, slug: Slug, status: 'draft' | 'published' = 'published'): Promise<Place> => {
  const place = (field: string, id: string): Place => ({ path: `/${slug}/${id}`, table: slug.replaceAll('-', '_'), field, id })
  if (slug === 'quote-requests') {
    const [row] = await q(payload, `INSERT INTO quote_requests (company_name, contact_name, email, topic) VALUES ('Example Ltd', 'Sam Test', $1, 'Other') RETURNING id`, [`${uid()}@test.invalid`])
    return place('companyNote', row.id)
  }
  if (slug === 'companies') return place('name', (await q(payload, `INSERT INTO companies (name, trusted, blocked) VALUES ('Example Ltd', false, false) RETURNING id`))[0].id)
  if (slug === 'media') {
    const data = await png()
    return place('alt', (await op(payload, 'create', 'media', { alt: 'Logo' }, { file: { data, mimetype: 'image/png', name: `${uid()}.png`, size: data.length } })).id)
  }
  if (slug === 'short-links') return place('targetUrl', (await op(payload, 'create', slug, { slug: `s-${uid()}`, targetUrl: 'https://a.test.invalid' })).id)
  const { id } = await op(payload, 'create', slug, { ...(await makeRow(payload, slug)), _status: status }, { draft: status === 'draft' })
  return place(slug === 'pages' ? 'title' : 'sourceUrl', id)
}

export const openPage = async (who: Browser, { path }: Place): Promise<string> => (await who.send('GET', `${path}?draft=true&depth=0`)).body.updatedAt ?? 'none'

export const bodyFor = ({ field }: Place, word: string): Record<string, unknown> => ({ [field]: /Url$/.test(field) ? `https://${word.replace(/\W/g, '-')}.test.invalid/` : word })

// `opened` left out: a save as our scripts send it.
export const saveOn = (who: Browser, place: Place, word: string, opened?: unknown, status: 'draft' | 'published' = 'published') => {
  const drafts = DRAFTS.has(place.path.split('/')[1])
  const body = { ...bodyFor(place, word), ...(drafts && { _status: status }), ...(opened !== undefined && { openedVersion: opened }) }
  return who.send('PATCH', `${place.path}?depth=0${drafts && status === 'draft' ? '&draft=true' : ''}`, body)
}
