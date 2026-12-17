import type { Metadata } from 'next'
import { getVisaSteps } from '../../../../site/data'
import { text } from '../../../../site/text'
import { VisaView } from '../../../../site/views'

export const metadata: Metadata = { title: text.visa.title }
export default async function Page() {
  return <VisaView steps={await getVisaSteps()} />
}
