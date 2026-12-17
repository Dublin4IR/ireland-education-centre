import type { Metadata } from 'next'
import { getEssentials } from '../../../../site/data'
import { text } from '../../../../site/text'
import { EssentialsView } from '../../../../site/views'

export const metadata: Metadata = { title: text.essentials.title }
export default async function Page() {
  return <EssentialsView rows={await getEssentials()} />
}
