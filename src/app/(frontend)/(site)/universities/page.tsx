import type { Metadata } from 'next'
import { getPartners } from '../../../../site/data'
import { text } from '../../../../site/text'
import { PartnersView } from '../../../../site/views'

export const metadata: Metadata = { title: text.universities.title }
export default async function Page() {
  return <PartnersView partners={await getPartners()} />
}
