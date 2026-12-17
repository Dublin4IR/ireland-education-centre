import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { getPage } from '../../../../../site/data'
import { isSlug } from '../../../../../site/rules'
import { LegalView } from '../../../../../site/views'

type Props = { params: Promise<{ slug: string }> }
const load = async ({ params }: Props) => {
  const { slug } = await params
  return isSlug(slug) ? getPage(slug) : null
}
export async function generateMetadata(props: Props): Promise<Metadata> {
  return { title: (await load(props))?.title }
}

export default async function Page(props: Props) {
  const page = await load(props)
  if (!page) notFound()
  return <LegalView page={page} />
}
