import type { Metadata } from 'next'
import { getGuide } from '../../../../site/data'
import { POPULAR_GUIDE_ORDER, text } from '../../../../site/text'
import { GuideView } from '../../../../site/views'

export const metadata: Metadata = { title: text.guide.title }
export default async function Page() {
  const rows = await getGuide()
  // The fixed order of the guide (L1-23); a page outside the list follows the listed ones.
  const rank = (slug: string) => (POPULAR_GUIDE_ORDER.includes(slug) ? POPULAR_GUIDE_ORDER.indexOf(slug) : POPULAR_GUIDE_ORDER.length)
  return <GuideView sections={[...rows].sort((a, b) => rank(a.slug) - rank(b.slug) || a.slug.localeCompare(b.slug))} />
}
