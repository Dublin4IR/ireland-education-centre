import config from '@payload-config'
import type { Metadata } from 'next'
import { getPayload } from 'payload'
import { cleanQuery } from '../../../../site/rules'
import { search } from '../../../../site/search'
import { text } from '../../../../site/text'
import { SearchView } from '../../../../site/views'

export const metadata: Metadata = { title: text.search.title }
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const { q = '' } = await searchParams
  if (typeof q !== 'string' || !q.trim()) return <SearchView q="" hits={[]} />
  const clean = cleanQuery(q)
  if (!clean) return <SearchView q="" hits={[]} message={text.search.tooLong} />
  return <SearchView q={clean} hits={await search(await getPayload({ config }), clean)} />
}
