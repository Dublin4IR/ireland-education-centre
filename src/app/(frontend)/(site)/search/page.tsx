import config from '@payload-config'
import type { Metadata } from 'next'
import { headers } from 'next/headers.js'
import { getPayload } from 'payload'
import { cleanQuery } from '../../../../site/rules'
import { search, searchedTooMuch } from '../../../../site/search'
import { text } from '../../../../site/text'
import { SearchView } from '../../../../site/views'

export const metadata: Metadata = { title: text.search.title }
export default async function Page({ searchParams }: { searchParams: Promise<{ q?: string | string[] }> }) {
  const { q = '' } = await searchParams
  if (typeof q !== 'string' || !q.trim()) return <SearchView q="" hits={[]} />
  const clean = cleanQuery(q)
  if (!clean) return <SearchView q="" hits={[]} message={text.search.tooLong} />
  const payload = await getPayload({ config })
  if (await searchedTooMuch({ headers: await headers(), payload })) return <SearchView q={clean} hits={[]} message={text.search.tooMany} />
  return <SearchView q={clean} hits={await search(payload, clean)} />
}
