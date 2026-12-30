import './r4b.dom' // first: what follows looks for a browser when it is loaded
import config from '@payload-config'
import { getClientConfig } from '@payloadcms/ui/utilities/getClientConfig'
import { readFileSync } from 'node:fs'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { PathParamsContext, PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { createLocalReq, type Payload } from 'payload'
import { act, Fragment, type ComponentType, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { vi } from 'vitest'
import './adminForm.helpers' // for its side effect: Payload's style sheets load as nothing
import type { Browser } from './http'

// The page of one row in the staff panel, as far as our own parts go: Payload's real form, modals and messages in a fake browser,
// with the parts that the config names, talking to the real API as the person given. Payload's server function only fills the form.
// A file using this needs the next/headers fake of test/http.ts, and no `@vitest-environment` (test/r4b.dom.ts says why).

type Row = Record<string, unknown> & { id: string }
type Place = string | { path: string; exportName?: string; clientProps?: object; serverProps?: object }
type FieldConfig = { name?: string; type: string; admin?: { components?: { Field?: Place } } }
type Any = ComponentType<Record<string, unknown>>
const ours = import.meta.glob<Record<string, unknown>>('../src/**/*.tsx')

export const openStaffPage = async (payload: Payload, as: Browser & { id: string }, slug: string, id: string, { hasPublishedDoc = false, unpublishedVersionCount = 0, account = false } = {}) => {
  const ui = await import('@payloadcms/ui')
  const { initI18n } = await import('@payloadcms/translations')
  const done = await config
  const i18n = await initI18n({ config: done.i18n, context: 'client', language: 'en' })
  const clientConfig = getClientConfig({ config: done, i18n, importMap: {}, user: true } as never)

  const read = await as.send('GET', `/${slug}/${id}?draft=true&depth=0`)
  if (read.status !== 200) throw new Error(`${slug} ${id}: ${read.status}`)
  const doc = read.body as Row
  const user = { ...(await payload.findByID({ collection: 'users', id: as.id, depth: 0 })), collection: 'users' as const, _strategy: 'totp' }

  const req = await createLocalReq({ user: user as never }, payload)
  const draw = async (place: Place, key: string, more: object = {}): Promise<ReactNode> => {
    const { path, exportName, clientProps, serverProps } = typeof place === 'string' ? { path: place, exportName: undefined, clientProps: {}, serverProps: {} } : place
    const [file, name] = path.split('#')
    const at = `../src${file.replace(/\.tsx$/, '')}.tsx`
    if (!ours[at]) return null // Payload's own
    const Component = (await ours[at]())[exportName ?? name ?? 'default'] as Any
    if (/^\s*['"]use client/.test(readFileSync(new URL(at, import.meta.url), 'utf8'))) return <Component key={key} {...clientProps} {...more} />
    const props = { id, data: doc, siblingData: doc, doc, collectionSlug: slug, operation: 'update', payload, req, user, i18n: req.i18n, permissions: true, readOnly: false, ...clientProps, ...serverProps, ...more }
    return <Fragment key={key}>{await (Component as unknown as (p: object) => Promise<ReactNode>)(props)}</Fragment>
  }
  const collection = done.collections.find((c) => c.slug === slug)!
  const edit = (collection.admin.components?.edit ?? {}) as Record<string, Place | Place[] | undefined>
  // Payload's own bar with the state of the row and the buttons, with our parts where the config puts them.
  const slots: Record<string, ReactNode> = {}
  for (const [slot, places] of Object.entries(edit)) {
    // `account`: one's own page, /admin/account. Payload draws the fields there and none of these.
    if (places && !account) slots[slot.replace(/^./, (c) => c.toUpperCase())] = await Promise.all((Array.isArray(places) ? places : [places]).map((place, i) => draw(place, `${slot}${i}`)))
  }
  const parts: ReactNode[] = []
  for (const field of collection.fields as FieldConfig[]) {
    // Only fields that are nothing but a part of ours. The boxes of a form have tests of their own.
    if (field.type === 'ui' && field.admin?.components?.Field) parts.push(await draw(field.admin.components.Field, `field ${field.name}`, { field, path: field.name, schemaPath: `${slug}.${field.name}` }))
  }

  const sent: { method: string; path: string; body: Record<string, unknown> | null; status: number }[] = []
  const before: { run?: () => Promise<unknown> } = {} // once, just before the next change goes out
  const asked: string[] = []
  let yes = true
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('confirm', (question: string) => (asked.push(question), yes))
  vi.stubGlobal('fetch', async (url: string | URL, init: RequestInit = {}) => {
    const path = String(url).replace(/^https?:\/\/[^/]+/, '').replace(/^\/api/, '')
    const method = (init.method ?? 'GET').toUpperCase()
    if (/^\/payload-(preferences|locked)/.test(path)) return Response.json({ docs: [] })
    const text = init.body instanceof FormData ? String(init.body.get('_payload')) : init.body ? String(init.body) : undefined
    if (method !== 'GET') {
      const { run } = before
      before.run = undefined
      await run?.()
    }
    const res = await as.fetch(method, path, text)
    if (method !== 'GET') sent.push({ method, path, body: text ? JSON.parse(text) : null, status: res.status })
    return res
  })

  const form: { submit?: (options?: object) => Promise<unknown>; dispatchFields?: (action: object) => void } = {}
  const Handle = () => (Object.assign(form, ui.useForm()), null)
  // As Payload's page does after a save: it keeps the row of the answer.
  const Saving = (props: Record<string, unknown>) => {
    const { setData } = ui.useDocumentInfo()
    return <Form {...props} onSuccess={(json: { doc: Row }) => setData(json.doc)} />
  }
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} }
  const stateOf = (data: Row) => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, { value, initialValue: value, valid: true, passesCondition: true }]))
  const state = stateOf(doc)
  // Payload fills the form again from the data it is given, or from the boxes, and drops every box that is no field.
  const serverFunction = async ({ args }: { args: { data?: Row; formState?: typeof state } }) => ({
    state: args.data ? stateOf(args.data) : Object.fromEntries(Object.entries(args.formState ?? state).filter(([key]) => key in doc)),
  })
  const [Root, Info, Form, Controls] = [ui.RootProvider, ui.DocumentInfoProvider, ui.Form, ui.DocumentControls] as unknown as Any[]
  const allowed = { create: false, read: true, update: true, delete: false, fields: true } // Payload's own "Delete" and "Create New" stay out of it
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const settle = (ms = 30) => act(async () => void (await new Promise((ready) => setTimeout(ready, ms))))
  await act(async () =>
    root.render(
      <AppRouterContext.Provider value={router as never}>
        <PathnameContext.Provider value={`/admin/collections/${slug}/${id}`}>
          <SearchParamsContext.Provider value={new URLSearchParams()}>
            <PathParamsContext.Provider value={{}}>
              <Root
                config={clientConfig} dateFNSKey={i18n.dateFNSKey} fallbackLang="en" languageCode="en" languageOptions={[]} permissions={{ collections: { [slug]: allowed } }}
                serverFunction={serverFunction} theme="light" translations={i18n.translations} user={user}
              >
                <Info
                  id={id} collectionSlug={slug} initialData={doc} initialState={state} docPermissions={allowed} hasSavePermission hasPublishPermission hasPublishedDoc={hasPublishedDoc}
                  unpublishedVersionCount={unpublishedVersionCount} versionCount={1} mostRecentVersionIsAutosaved={false} isLocked={false} currentEditor={null} lastUpdateTime={0}
                >
                  <Saving action={`/api/${slug}/${id}?depth=0`} method="PATCH" initialState={state}>
                    <Controls
                      apiURL="" BeforeDocumentControls={slots.BeforeDocumentControls} customComponents={slots} data={doc} EditMenuItems={slots.EditMenuItems} disableActions={false} hasPublishPermission hasSavePermission
                      id={id} isEditing permissions={allowed} slug={slug} user={user}
                    />
                    {parts}
                    <Handle />
                  </Saving>
                </Info>
              </Root>
            </PathParamsContext.Provider>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    ),
  )
  await settle()
  // Payload's page fills the form once more after the first render. Without it a part that adds a box at the first render loses it here.
  await act(async () => form.dispatchFields!({ type: 'REPLACE_STATE', state: stateOf(doc), optimize: false }))
  await settle()

  const words = () => {
    const page = document.body.cloneNode(true) as HTMLElement
    for (const code of page.querySelectorAll('style, script')) code.remove()
    return page.textContent ?? ''
  }
  const buttons = (name: RegExp) => [...document.querySelectorAll('button')].filter((b) => name.test(b.textContent!.trim()))
  const click = async (button: HTMLElement) => {
    await act(async () => button.click())
    await settle()
  }
  return {
    doc, sent, asked, words, buttons, click, settle,
    before: (run: () => Promise<unknown>) => void (before.run = run),
    answer: (say: boolean) => void (yes = say),
    // Presses "yes" or "no" in a dialog on the page, when the part asks that way and not with the browser's own question.
    dialog: async (name: RegExp, not: HTMLElement[] = []) => {
      const found = buttons(name).filter((b) => !not.includes(b)).at(-1)
      if (found) await click(found)
      return Boolean(found)
    },
    type: (path: string, value: unknown) => act(async () => form.dispatchFields!({ type: 'UPDATE', path, value })),
    save: async () => {
      await act(async () => void (await form.submit!()))
      await settle()
    },
    until: async (check: () => void) => {
      await vi.waitFor(async () => {
        await settle(10)
        check()
      }, 4_000)
    },
    close: async () => {
      await act(async () => root.unmount())
      box.remove()
      document.body.innerHTML = ''
      vi.unstubAllGlobals()
    },
  }
}
