import type { Metadata } from 'next'
import { getScholarships } from '../../../../site/data'
import { text } from '../../../../site/text'
import { ScholarshipsView } from '../../../../site/views'

export const metadata: Metadata = { title: text.scholarships.title }
export default async function Page() {
  return <ScholarshipsView rows={await getScholarships()} />
}
