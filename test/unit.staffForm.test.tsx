// @vitest-environment happy-dom
import { act, useEffect, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { centsToEuro, euroToCents } from '../src/facts/money'
import { onlyChosen, withoutFalseAlarm } from '../src/staff/formState'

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
const doc: Record<string, unknown> = { id: '1', data: { updatedAt: '2026-12-01T10:00:00.000Z' }, setData: vi.fn() }
const ui = vi.hoisted(() => ({ reset: vi.fn(), success: vi.fn(), error: vi.fn() }))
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
    useForm: () => ({ getField: (path: string) => form.fields[path], getFields: () => form.fields, reset: ui.reset, setModified: form.setModified }),
    useConfig: () => ({ config: { routes: { api: '/api' } } }),
    useModal: () => ({ toggleModal: () => {} }),
    useTranslation: () => ({ i18n: { language: 'en' }, t: (key: string) => key }),
    toast: ui,
    Button: ({ children, id, onClick }: { children: React.ReactNode; id: string; onClick: () => void }) => <button id={id} onClick={onClick}>{children}</button>,
    ConfirmationModal: ({ onConfirm }: { onConfirm: () => void }) => <button id="confirm" onClick={onConfirm} />,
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

it('Payload fills the form at the first render with the same object: the version is there all the same', async () => {
  const { OpenedVersion } = await import('../src/components/OpenedVersion')
  const Form = (await import('@payloadcms/ui')).Form as unknown as ComponentType<Record<string, unknown>>
  const first: Fields = { updatedAt: { value: '2026-12-01T10:00:00.000Z' } }
  const Filled = () => (useEffect(() => form.set(first), []), (<Form first={first}><OpenedVersion /></Form>)) // a parent's effect runs after ours
  const root = createRoot(document.createElement('div'))
  await act(async () => root.render(<Filled />))
  expect(form.fields.openedVersion?.value).toBe('2026-12-01T10:00:00.000Z')
  await act(async () => root.unmount())
})

it('a staff page keeps the four fields as they were stored, not what is typed and not when the row changed', async () => {
  const { OpenedVersion } = await import('../src/components/OpenedVersion')
  const Form = (await import('@payloadcms/ui')).Form as unknown as ComponentType<Record<string, unknown>>
  const before = { ...doc }
  const stored = { name: 'Pat "P" Ó', email: 'pat@example.com', role: 'editor', deactivatedAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00.000Z' }
  const root = createRoot(document.createElement('div'))
  const draw = (data: object | undefined, id: string | undefined = '1') => (Object.assign(doc, { id, collectionSlug: 'users', data }), act(async () => root.render(<Form key="one" n={JSON.stringify(data)} first={{ name: { value: 'typed' } }}><OpenedVersion /></Form>)))
  try {
    await draw(stored)
    expect(form.fields.openedVersion.value).toBe('["Pat \\"P\\" Ó","pat@example.com","editor","2026-12-01T10:00:00.000Z"]')
    await draw({ ...stored, name: 'Pat', deactivatedAt: null }) // a good save
    expect(form.fields.openedVersion.value).toBe('["Pat","pat@example.com","editor",null]')
    doc.id = undefined
    await act(async () => root.render(<Form key="new" first={{}}><OpenedVersion /></Form>))
    expect(form.fields.openedVersion, 'a new person').toBeUndefined()
  } finally {
    await act(async () => root.unmount())
    Object.assign(doc, { collectionSlug: undefined }, before)
  }
})

describe('"Revert to published"', () => {
  const press = async (answers: [number, unknown][]) => {
    const { Status } = await import('../src/components/OpenedVersion')
    const sent: { method?: string; body?: string }[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { method?: string; body?: string }) => (sent.push(init), new Response(JSON.stringify(answers[sent.length - 1][1]), { status: answers[sent.length - 1][0] }))))
    form.fields = { openedVersion: { value: 'the version of this page' } }
    const count = { incrementVersionCount: vi.fn(), setMostRecentVersionIsAutosaved: vi.fn(), setUnpublishedVersionCount: vi.fn() }
    Object.assign(doc, { collectionSlug: 'partners', docPermissions: { update: true }, hasPublishedDoc: true, unpublishedVersionCount: 1, ...count })
    const box = document.createElement('div')
    const root = createRoot(box)
    await act(async () => root.render(<Status />))
    await act(async () => box.querySelector<HTMLButtonElement>('#confirm')!.click())
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
    return { count, sent }
  }
  it('sends the published row with the version the page was opened with', async () => {
    const { count, sent } = await press([[200, { name: 'Published' }], [200, { doc: { name: 'Published' }, message: 'Saved' }]])
    expect(sent.map((s) => s.method)).toEqual([undefined, 'PATCH'])
    expect(JSON.parse(sent[1].body!)).toEqual({ name: 'Published', openedVersion: 'the version of this page' })
    expect(ui.reset).toHaveBeenCalledExactlyOnceWith({ name: 'Published' })
    expect(count.setUnpublishedVersionCount).toHaveBeenCalledExactlyOnceWith(0)
    expect(ui.success).toHaveBeenCalledExactlyOnceWith('Saved')
  })
  it('refused: the words of the server, and the page stays as it was', async () => {
    const { count } = await press([[200, { name: 'Published' }], [409, { errors: [{ message: 'changed' }] }]])
    expect(ui.error).toHaveBeenCalledExactlyOnceWith('changed')
    expect(ui.reset).not.toHaveBeenCalled()
    expect(count.setUnpublishedVersionCount).not.toHaveBeenCalled()
  })
  it('the published row cannot be read (the login has ended): nothing is sent', async () => {
    const { sent } = await press([[403, { errors: [{ message: 'Your login has ended.' }] }]])
    expect(sent).toHaveLength(1)
    expect(ui.error).toHaveBeenCalledExactlyOnceWith('Your login has ended.')
  })
})

it('the window "Document modified" is off on staff pages only', () => {
  const asked = (collectionSlug: string, name = 'form-state') => withoutFalseAlarm({ name, args: { collectionSlug, checkForStaleData: true } }).args.checkForStaleData
  expect([asked('users'), asked('partners'), asked('accounts'), asked('users', 'other')]).toEqual([false, true, true, true])
})

it('"Edit many": a box that was taken away is emptied and not sent, the chosen ones stay as they are', () => {
  const formState = { sourceUrl: { value: 'gone' }, 'seo.title': { value: 'kept' }, 'seo.text': { value: 'gone' }, 'rows.0.a': { value: 1 } }
  const state = { ...formState, checkedOn: { value: 'new' } }
  const answer = (args: object, name = 'form-state') => onlyChosen({ name, args: { formState, ...args } }, { state, more: 1 }) as { state: Record<string, unknown> }
  const out = { disableFormData: true, valid: true, value: undefined, initialValue: undefined }
  expect(answer({ select: { checkedOn: true, rows: true, seo: { title: true } } })).toEqual({ more: 1, state: { ...state, sourceUrl: out, 'seo.text': out } })
  expect(answer({ select: {} }).state).toEqual({ sourceUrl: out, 'seo.title': out, 'seo.text': out, 'rows.0.a': out, checkedOn: { value: 'new' } })
  expect(answer({}).state, 'an ordinary page').toBe(state)
  expect(answer({ select: {} }, 'other').state).toBe(state)
  expect(onlyChosen({ name: 'form-state', args: { formState, select: {} } }, { errors: [] })).toEqual({ errors: [] })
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
