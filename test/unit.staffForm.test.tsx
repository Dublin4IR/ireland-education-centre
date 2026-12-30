// @vitest-environment happy-dom
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { centsToEuro, euroToCents } from '../src/facts/money'

describe('euro and cents', () => {
  it('there and back for every whole cent it is tried with', () => {
    for (const cents of [0, 1, 9, 10, 29, 99, 100, 1999, 100_000, 1_250_050, 999_999_999]) expect(euroToCents(centsToEuro(cents))).toBe(cents)
    expect(centsToEuro(999_999_999)).toBe('9,999,999.99')
  })
  it('refuses what can be read in two ways', () => {
    for (const text of ['12.500', '12,50', '1,2500', ',500', '1e5', '-1', '+1', '1.', '.5', '1 000', '€5', '٣', '9'.repeat(20)]) expect(euroToCents(text), text).toBeNull()
  })
})

// Payload's real form contexts, without the rest of its screen.
const doc = { id: '1', data: { updatedAt: '2026-12-01T10:00:00.000Z' }, setData: vi.fn() }
vi.mock('@payloadcms/ui', async () => {
  const { createContext, useContext, useState } = await import('react')
  const Form = createContext<Record<string, unknown>>({})
  const use = () => useContext(Form)
  return {
    Form: ({ children, first }: { children: React.ReactNode; first: Record<string, { value: unknown }> }) => {
      const [fields, set] = useState(first)
      const dispatch = ({ path, value }: { path: string; value: unknown }) => set((now) => ({ ...now, [path]: { value } }))
      Object.assign(form, { fields, set })
      return <Form value={{ fields, dispatch }}>{children}</Form>
    },
    useAllFormFields: () => [use().fields, use().dispatch],
    useDocumentInfo: () => doc,
    useForm: () => ({ getFields: () => form.fields, setModified: form.setModified }),
    useFormProcessing: () => form.processing,
    useFormSubmitted: () => form.submitted,
  }
})
type Fields = Record<string, { value: unknown }>
const form = vi.hoisted(() => ({ fields: {} as Fields, set: (() => {}) as (fields: Fields) => void, setModified: vi.fn(), processing: false, submitted: false }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
afterEach(() => vi.clearAllMocks())

it('the form always holds the version it shows, also after Payload fills it again', async () => {
  const { OpenedVersion } = await import('../src/components/OpenedVersion')
  const Form = (await import('@payloadcms/ui')).Form as unknown as ComponentType<Record<string, unknown>>
  const at = (updatedAt: string): Fields => ({ updatedAt: { value: updatedAt } })
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Form first={at('2026-12-01T10:00:00.000Z')}><OpenedVersion /></Form>))
  expect(form.fields.openedVersion.value).toBe('2026-12-01T10:00:00.000Z')
  await act(async () => form.set(at('2026-12-01T10:00:00.000Z'))) // the same values once more: what Payload does on opening
  expect(form.fields.openedVersion?.value).toBe('2026-12-01T10:00:00.000Z')
  await act(async () => form.set(at('2026-12-02T10:00:00.000Z'))) // a save, or "Revert to published"
  expect(form.fields.openedVersion.value).toBe('2026-12-02T10:00:00.000Z')
  expect(doc.setData).toHaveBeenLastCalledWith({ updatedAt: '2026-12-02T10:00:00.000Z' })
  await act(async () => root.unmount())
})

it('a refused save leaves the form unsaved, a good one does not', async () => {
  const { KeepUnsaved } = await import('../src/components/KeepUnsaved')
  const root = createRoot(document.createElement('div'))
  const now = (processing: boolean, submitted: boolean) => act(async () => (Object.assign(form, { processing, submitted }), root.render(<KeepUnsaved key="one" {...{ n: `${processing}${submitted}` }} />)))
  for (const [processing, submitted] of [[false, false], [true, true], [true, false], [false, false]]) await now(processing, submitted)
  expect(form.setModified).not.toHaveBeenCalled()
  await now(true, true)
  await now(false, true)
  expect(form.setModified).toHaveBeenCalledExactlyOnceWith(true)
  await act(async () => root.unmount())
})
