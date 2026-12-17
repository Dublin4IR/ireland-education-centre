import type { Metadata } from 'next'
import { getCostFigures } from '../../../../site/data'
import { text } from '../../../../site/text'
import { CalculatorView } from '../../../../site/views'

export const metadata: Metadata = { title: text.calculator.title }
export default async function Page() {
  return <CalculatorView figures={await getCostFigures()} />
}
