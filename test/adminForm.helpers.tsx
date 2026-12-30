import config from '@payload-config'
import { getClientConfig } from '@payloadcms/ui/utilities/getClientConfig'
import { registerHooks } from 'node:module'
import type { ClientField, Field, SanitizedConfig } from 'payload'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { act, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'

// Payload's real form in a fake browser, with one box of ours in it, exactly as the config says: our own component when the
// field names one, Payload's otherwise. The server is a fake `fetch` that keeps what a save sends.
// A file using this needs `// @vitest-environment happy-dom` at its top.

// Payload's own files import style sheets, which Node cannot load.
registerHooks({
  load: (url, context, next) => (/\.s?css$/.test(url) ? { format: 'module', source: '', shortCircuit: true } : next(url, context)),
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }

type Named = Field & { name: string; type: string; label?: unknown; hidden?: boolean; fields?: Field[]; tabs?: { fields: Field[] }[]; blocks?: { fields: Field[] }[] }
type Admin = { hidden?: unknown; readOnly?: boolean; placeholder?: unknown; date?: { pickerAppearance?: string }; components?: { Field?: unknown; Cell?: unknown } }
export type Place = { at: string; field: Named; admin: Admin }

// Every field of the finished config, those inside lists and groups too.
export const everyField = async (): Promise<Place[]> => {
  const done: SanitizedConfig = await config
  const walk = (fields: Field[], at: string): Place[] =>
    (fields as Named[]).flatMap((field) => [
      { at: `${at}.${field.name ?? field.type}`, field, admin: (field.admin ?? {}) as Admin },
      ...[field.fields, ...(field.tabs ?? []).map((t) => t.fields), ...(field.blocks ?? []).map((b) => b.fields)].flatMap((inner) => (inner ? walk(inner, `${at}.${field.name ?? field.type}`) : [])),
    ])
  return [...done.collections, ...done.globals].flatMap((c) => walk(c.fields, c.slug))
}
export const fieldAt = async (at: string): Promise<Place> => {
  const found = (await everyField()).find((f) => f.at === at)
  if (!found) throw new Error(`no field ${at}`)
  return found
}

const ours = import.meta.glob<Record<string, ComponentType<never>>>('../src/**/*.tsx')
// '/components/EuroBox#EuroBox', or { path, exportName, clientProps }: what Payload's import map accepts.
const load = async (component: unknown) => {
  const { path, exportName, clientProps } = typeof component === 'string' ? { path: component, exportName: undefined, clientProps: {} } : (component as { path: string; exportName?: string; clientProps?: object })
  const [file, name] = path.split('#')
  const found = ours[`../src${file.replace(/\.tsx$/, '')}.tsx`]
  if (!found) throw new Error(`${path} is not a file under src`)
  return { Component: (await found())[exportName ?? name ?? 'default'] as ComponentType<Record<string, unknown>>, clientProps: clientProps ?? {} }
}

// Only fields at the top of a form: every box with a date or an amount is one.
const clientField = async (at: string): Promise<ClientField> => {
  const { clientConfig } = await panel()
  const [slug, name] = at.split('.')
  const { fields } = [...clientConfig.collections, ...clientConfig.globals].find((c) => c.slug === slug)!
  const field = (fields as (ClientField & { name?: string })[]).find((f) => f.name === name)
  if (!field) throw new Error(`${at} is not at the top of the form: teach this helper`)
  return field
}

let ready: ReturnType<typeof make> | undefined
const make = async () => {
  const ui = await import('@payloadcms/ui')
  const { initI18n } = await import('@payloadcms/translations')
  const done = await config
  const i18n = await initI18n({ config: done.i18n, context: 'client', language: 'en' })
  const clientConfig = getClientConfig({ config: done, i18n, importMap: {}, user: true } as never)
  return { ui, i18n, clientConfig }
}
const panel = () => (ready ??= make())

export type Sent = { url: string; method: string; body: Record<string, unknown> }
type Setup = { value?: unknown; answer?: () => Response }

export const openForm = async (at: string, { value, answer = () => Response.json({ message: 'Updated successfully.', doc: {} }) }: Setup = {}) => {
  const { ui, i18n, clientConfig } = await panel()
  const { field: whole, admin } = await fieldAt(at)
  const field = await clientField(at)
  const custom = admin.components?.Field ? await load(admin.components.Field) : null
  const Box = (custom?.Component ?? (whole.type === 'date' ? ui.DateTimeField : ui.NumberField)) as ComponentType<Record<string, unknown>>
  const name = whole.name

  const sent: Sent[] = []
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    if (!['POST', 'PATCH'].includes((init.method ?? 'GET').toUpperCase()) || !String(url).includes('/save')) return Response.json({})
    const text = init.body instanceof FormData ? String(init.body.get('_payload')) : String(init.body)
    sent.push({ url: String(url), method: init.method!, body: JSON.parse(text) })
    return answer()
  })

  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const api: { submit?: (options?: object) => Promise<unknown>; getData?: () => Record<string, unknown>; replaceState?: (state: object) => void } = {}
  const Buttons = () => {
    Object.assign(api, ui.useForm())
    return null
  }
  const state = (now: unknown) => ({ [name]: { value: now, initialValue: now, valid: true, passesCondition: true } })
  const Root = ui.RootProvider as unknown as ComponentType<Record<string, unknown>>
  const Form = ui.Form as unknown as ComponentType<Record<string, unknown>>
  const tree: ReactNode = (
    <Root
      config={clientConfig}
      dateFNSKey={i18n.dateFNSKey}
      fallbackLang="en"
      languageCode="en"
      languageOptions={[]}
      permissions={{}}
      serverFunction={async () => ({})}
      theme="light"
      translations={i18n.translations}
      user={null}
    >
      <Form action="/save" method="PATCH" initialState={state(value)}>
        <Box field={field} path={name} schemaPath={at} permissions={true} readOnly={false} {...custom?.clientProps} />
        <Buttons />
      </Form>
    </Root>
  )
  await act(async () =>
    root.render(
      <AppRouterContext.Provider value={router as never}>
        <PathnameContext.Provider value="/admin/collections/x/1">
          <SearchParamsContext.Provider value={new URLSearchParams()}>
            <PathParamsContext.Provider value={{}}>{tree}</PathParamsContext.Provider>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    ),
  )
  await act(async () => void (await new Promise((done) => setTimeout(done, 20))))

  const input = () => box.querySelector<HTMLInputElement>('input:not([type=hidden])')!
  const event = (type: string, Kind: new (type: string, init?: EventInit) => Event = Event) => input().dispatchEvent(new Kind(type, { bubbles: true }))
  // As a person does: every letter is an event of its own, then the box loses the focus.
  const type = async (text: string, pasted = false) => {
    await act(async () => {
      input().focus()
      event('focusin', FocusEvent)
    })
    const set = (now: string) =>
      act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), now)
        event('input')
      })
    await set('')
    if (pasted) await set(text)
    else for (let n = 1; n <= text.length; n++) await set(text.slice(0, n))
    await act(async () => {
      input().blur()
      event('focusout', FocusEvent)
      await new Promise((done) => setTimeout(done, 20))
    })
  }
  // The value a save sends for this box, or 'nothing sent' when the page itself refused. `draft`: as "Save Draft" does it.
  const save = async (draft = false) => {
    const before = sent.length
    await act(async () => {
      await api.submit!({ ...(draft ? { overrides: { _status: 'draft' }, skipValidation: true } : {}) })
      await new Promise((done) => setTimeout(done, 20))
    })
    return sent.length === before ? 'nothing sent' : sent.at(-1)!.body[name]
  }
  const shown = () => input().value
  // All words on the page, messages at its edge included, without the calendar that opens under a date box.
  const words = () => {
    const page = document.body.cloneNode(true) as HTMLElement
    for (const style of page.querySelectorAll('style, script, .react-datepicker-popper, .react-datepicker__aria-live')) style.remove()
    return page.textContent ?? ''
  }
  const put = (now: unknown) => act(async () => api.replaceState!(state(now)))
  const close = async () => {
    await act(async () => root.unmount())
    box.remove()
    vi.unstubAllGlobals()
  }
  return { box, input, type, save, shown, words, put, close, sent, value: () => api.getData!()[name] }
}

export const cell = async (at: string, cellData: unknown) => {
  const { admin, field: whole } = await fieldAt(at)
  if (!admin.components?.Cell) return `(Payload's own) ${String(cellData)}`
  const { Component, clientProps } = await load(admin.components.Cell)
  const box = document.createElement('div')
  const root = createRoot(box)
  const field = await clientField(at)
  await act(async () => root.render(<Component cellData={cellData} rowData={{ id: 'x', [whole.name]: cellData }} field={field} collectionSlug={at.split('.')[0]} {...clientProps} />))
  const text = box.textContent ?? ''
  await act(async () => root.unmount())
  return text
}
