import { expect, it } from 'vitest'
import { companyText as t } from '../src/app/(frontend)/account/company/text'

it('the last question before deleting names the companies only when there are any', () => {
  expect(t.settings.removeAsk([])).not.toContain('only company admin')
  expect(t.settings.removeAsk(['A Ltd', 'B Ltd'])).toContain('only company admin of: A Ltd, B Ltd.')
})
