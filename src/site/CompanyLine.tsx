import type { Settings } from './data'
import { text } from './text'

export type Company = Pick<Settings, 'companyName' | 'legalForm' | 'companyNumber' | 'registeredOffice'>
// In a file of its own: the last error page runs in the browser and must not bring the other views with it.
export const CompanyLine = ({ companyName, legalForm, companyNumber, registeredOffice }: Company) => (
  <p>
    {[companyName, legalForm].filter(Boolean).join(', ')}
    {companyNumber ? `. ${text.company.number}: ${companyNumber}` : ''}
    {registeredOffice ? `. ${text.company.registered}: ${registeredOffice}` : ''}
  </p>
)
