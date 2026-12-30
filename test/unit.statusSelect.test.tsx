// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// The status box with a made-up form around it: what it asks, and what it then puts in the form. The real one is looked at in a browser.
type Option = { label: string; value: string }
const now = vi.hoisted(() => ({ value: 'offer', initialValue: 'offer', closedAt: null as string | null, box: null as unknown }))
const setValue = vi.fn()
vi.mock('@payloadcms/ui', () => ({
  useField: () => ({ value: now.value, initialValue: now.initialValue, setValue }),
  useFormFields: (pick: (c: [object]) => unknown) => pick([{ closedAt: { value: now.closedAt } }]),
  SelectInput: (props: unknown) => ((now.box = props), null),
}))
const { StatusSelect } = await import('../src/components/StatusSelect')
const { StatusField } = await import('../src/components/Applications')

const confirm = vi.fn(() => true)
beforeEach(() => vi.stubGlobal('confirm', confirm))
afterEach(() => {
  Object.assign(now, { value: 'offer', initialValue: 'offer', closedAt: null })
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const options = [
  { label: 'Offer', value: 'offer', closing: false },
  { label: 'Sent on', value: 'sent_on', closing: false },
  { label: 'Refused', value: 'refused', closing: true },
  { label: 'Withdrawn', value: 'withdrawn', closing: true },
]
const box = () => {
  renderToStaticMarkup(<StatusSelect path="status" options={options} readOnly={false} />)
  return now.box as { options: Option[]; onChange: (o: Option) => void; value: string }
}
const choose = (value: string, yes = true) => {
  confirm.mockReturnValueOnce(yes)
  box().onChange({ label: '', value })
}

it('says which statuses close, and asks nothing by being shown', () => {
  expect(box().options.map((o) => o.label)).toEqual(['Offer', 'Sent on', 'Refused (closes the application)', 'Withdrawn (closes the application)'])
  now.value = 'refused' // as after a take over or a reload
  box()
  expect(confirm).not.toHaveBeenCalled()
})
it('asks once before a closing status; "No" puts nothing in the form', () => {
  choose('refused', false)
  expect(confirm).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^This closes the application\. Only an Admin can open it again\./))
  expect(setValue).not.toHaveBeenCalled()
  choose('refused')
  expect(setValue).toHaveBeenCalledExactlyOnceWith('refused')
})
it('does not ask for a status that keeps it open, nor for the one shown', () => {
  choose('sent_on')
  choose('offer')
  expect(confirm).not.toHaveBeenCalled()
})
it('does not ask from one closing status to another: saved, or just agreed to', () => {
  Object.assign(now, { value: 'refused', initialValue: 'refused', closedAt: '2026-12-01T00:00:00.000Z' })
  choose('withdrawn')
  Object.assign(now, { value: 'refused', initialValue: 'offer', closedAt: null })
  choose('withdrawn')
  expect(confirm).not.toHaveBeenCalled()
  expect(setValue).toHaveBeenCalledTimes(2)
})
it('asks by what is closed, not by the list: an Admin may have changed the list since', () => {
  Object.assign(now, { value: 'refused', initialValue: 'refused', closedAt: null })
  choose('withdrawn', false)
  expect(confirm).toHaveBeenCalledOnce()
  expect(setValue).not.toHaveBeenCalled()
})
it('gets from the settings which statuses close', async () => {
  const applicationStatuses = [{ key: 'offer', label: 'Offer', isClosing: false }, { key: 'refused', label: 'Refused', isClosing: true }]
  const field = await StatusField({ data: { status: 'offer', submittedAt: 'x', student: 'y' }, path: 'status', payload: { findGlobal: async () => ({ applicationStatuses }) }, req: { user: null } } as never)
  expect(field.props.options).toEqual([{ label: 'Offer', value: 'offer', closing: false }, { label: 'Refused', value: 'refused', closing: true }])
})
