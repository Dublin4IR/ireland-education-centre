import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getSettings } from '../../../../../site/data'
import { PillarView } from '../../../../../site/views'

type Props = { params: Promise<{ n: string }> }
const load = async ({ params }: Props) => {
  const { n } = await params
  const { pillars, trainingTopics } = await getSettings()
  return { pillar: pillars.find((p) => p.pillar === n), topics: trainingTopics }
}
export async function generateMetadata(props: Props): Promise<Metadata> {
  return { title: (await load(props)).pillar?.brandName }
}

export default async function Page(props: Props) {
  const { pillar, topics } = await load(props)
  if (!pillar) notFound()
  return <PillarView pillar={pillar} topics={topics} />
}
