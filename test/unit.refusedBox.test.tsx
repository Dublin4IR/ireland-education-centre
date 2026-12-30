// @vitest-environment happy-dom
import config from '@payload-config'
import { getClientConfig } from '@payloadcms/ui/utilities/getClientConfig'
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime'
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime'
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import './adminForm.helpers' // lets Node load Payload's style sheets
import { OTHER_COLLEGE } from '../src/facts/words'

// What a box shows after the server refused it, inside Payload's real form: a made-up form would only repeat what we believe of it.
// Fake are the save and the answer to "the form again", which Payload asks for after a change: no field in it has an error.
type Any = ComponentType<Record<string, unknown>>
// In small steps: React draws only at the end of an `act`, so in one long one Payload's timers would never see each other's work.
const wait = async (ms: number) => {
  for (const end = Date.now() + ms; Date.now() < end; ) await act(() => new Promise<void>((done) => setTimeout(done, 10)))
}
let make: () => Promise<Awaited<ReturnType<typeof openForm>>>
let form: Awaited<ReturnType<typeof openForm>>

const openForm = async (ui: typeof import('@payloadcms/ui'), clientConfig: unknown, i18n: { dateFNSKey: string; translations: unknown }) => {
  const { KeepUnsaved } = await import('../src/components/KeepUnsaved')
  const { CampusRefused } = await import('../src/components/CampusRefused')
  let answer = () => Response.json({ doc: {} })
  const takes = { save: 30, again: 0 } // ms
  const again = vi.fn(async ({ formState }: { formState: object }) => {
    await new Promise((done) => setTimeout(done, takes.again))
    return Object.fromEntries(Object.keys(formState).map((path) => [path, { valid: true, passesCondition: true }]))
  })
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal('fetch', async (url: string) => {
    if (!String(url).includes('/save')) return Response.json({})
    await new Promise((done) => setTimeout(done, takes.save))
    return answer()
  })
  const now = {} as ReturnType<typeof ui.useForm> & { modified: boolean }
  const boxes: Record<string, ReturnType<typeof ui.useField>> = {}
  const Look = () => (Object.assign(now, ui.useForm(), { modified: ui.useFormModified() }), null)
  const Box = ({ path }: { path: string }) => ((boxes[path] = ui.useField({ path })), null)
  const initialState = Object.fromEntries(['campus', 'course', 'fee'].map((path) => [path, { value: 'first', initialValue: 'first', valid: true, passesCondition: true }]))
  const onChange = [again]
  const Root = ui.RootProvider as unknown as Any
  const Form = ui.Form as unknown as Any
  const page = document.body.appendChild(document.createElement('div'))
  const root = createRoot(page)
  await act(async () =>
    root.render(
      <AppRouterContext.Provider value={{ push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as never}>
        <PathnameContext.Provider value="/admin/collections/offerings/1">
          <SearchParamsContext.Provider value={new URLSearchParams()}>
            <Root config={clientConfig} dateFNSKey={i18n.dateFNSKey} fallbackLang="en" languageCode="en" languageOptions={[]} permissions={{}} serverFunction={async () => ({})} theme="light" translations={i18n.translations} user={null}>
              <Form action="/save" method="PATCH" initialState={initialState} onChange={onChange}>
                <KeepUnsaved />
                <Look />
                {Object.keys(initialState).map((path) => <Box key={path} path={path} />)}
                <CampusRefused path="campus" />
              </Form>
            </Root>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    ),
  )
  await wait(400) // past what Payload does on opening
  // In two steps, as in a browser: the form is drawn as busy before the answer is in.
  const save = async (draft: boolean) => {
    let saved: Promise<unknown> | undefined
    await act(async () => void (saved = now.submit(draft ? { overrides: { _status: 'draft' }, skipValidation: true } : {})))
    await act(async () => void (await saved))
  }
  return {
    again,
    now,
    takes,
    choose: (path: string, value: string) => act(async () => boxes[path].setValue(value)),
    red: (path: string) => boxes[path].showError && boxes[path].errorMessage,
    words: () => page.querySelector('[role=alert]')?.textContent ?? null,
    refuse: (path: string, message: string, draft = false) => {
      answer = () => Response.json({ errors: [{ message, data: { errors: [{ path, message }] } }] }, { status: 400 })
      return save(draft)
    },
    refuseWithoutBox: (status: number) => {
      answer = () => Response.json({ errors: [{ message: 'No.' }] }, { status })
      return save(false)
    },
    close: async () => {
      await act(async () => root.unmount())
      page.remove()
      vi.unstubAllGlobals()
    },
  }
}

beforeAll(async () => {
  const ui = await import('@payloadcms/ui')
  const { initI18n } = await import('@payloadcms/translations')
  const done = await config
  const i18n = await initI18n({ config: done.i18n, context: 'client', language: 'en' })
  const clientConfig = getClientConfig({ config: done, i18n, importMap: {}, user: true } as never)
  make = () => openForm(ui, clientConfig, i18n)
})
afterEach(() => form.close())

it('a refused box stays red until something is changed, and the form counts as unsaved', async () => {
  form = await make()
  await form.choose('fee', 'second')
  await wait(400)
  for (const typed of ['third', 'fourth']) {
    await form.refuse('fee', 'Already there.')
    expect(form.red('fee')).toBe('Already there.')
    const asked = form.again.mock.calls.length
    await wait(1500)
    expect(form.red('fee'), 'gone with nothing changed').toBe('Already there.')
    expect(form.again.mock.calls.length, 'the form was asked for again').toBe(asked)
    expect(form.now.modified, 'leaving the page would not warn').toBe(true)
    await form.choose('fee', typed)
    await wait(600)
    expect(form.red('fee')).toBe(false)
  }
})

// Payload asks for the form again 250 ms after a change. Who presses Save sooner than that is answered gets the refusal first.
describe.each([
  ['soon after the last key', { wait: 100, save: 300, again: 300 }],
  ['while the form is asked for', { wait: 300, save: 30, again: 400 }],
  ['and the form comes very late', { wait: 300, save: 30, again: 1200 }],
])('Save %s', (_, { wait: pause, ...takes }) => {
  const refusedEarly = async () => {
    form = await make()
    Object.assign(form.takes, takes)
    await form.choose('fee', 'second')
    await wait(pause)
    await form.refuse('fee', 'Already there.')
    expect(form.red('fee')).toBe('Already there.')
    expect(form.again.mock.calls.length, 'the case is not the one meant').toBe(1)
  }
  it('the box stays red, and the form counts as unsaved', async () => {
    await refusedEarly()
    for (const end = Date.now() + 2500; Date.now() < end; ) {
      await wait(100)
      expect(form.red('fee'), 'gone with nothing changed').toBe('Already there.')
    }
    expect(form.now.modified, 'Save is grey, leaving would not warn').toBe(true)
    expect(form.again.mock.calls.length, 'the form was asked for again').toBe(1)
    await form.choose('fee', 'third')
    await wait(600 + takes.again)
    expect(form.red('fee')).toBe(false)
    await form.refuse('fee', 'Still there.')
    await wait(1500)
    expect(form.red('fee')).toBe('Still there.')
  })
  it('a change made before the form comes counts: the red goes and stays away', async () => {
    await refusedEarly()
    await form.choose('course', 'second')
    await wait(1000 + 2 * takes.again)
    expect(form.red('fee')).toBe(false)
    expect(form.now.modified).toBe(true)
  })
})

it('a change made at once after the refusal counts too', async () => {
  form = await make()
  await form.refuse('fee', 'Already there.')
  await form.choose('course', 'second')
  await wait(1000)
  expect(form.red('fee')).toBe(false)
  expect(form.now.modified).toBe(true)
})

it.each([401, 409])('%i, no box refused: Save is there again at once', async (status) => {
  form = await make()
  await form.choose('fee', 'second')
  await form.refuseWithoutBox(status)
  expect(form.now.modified).toBe(true)
  await wait(600)
  expect(form.now.modified).toBe(true)
})

it('a form that is filled again right after a refusal counts as unchanged', async () => {
  form = await make()
  await form.refuse('fee', 'Already there.')
  await act(async () => form.now.replaceState({ fee: { value: 'stored', initialValue: 'stored', valid: true, passesCondition: true } }))
  await wait(1000)
  expect(form.now.modified).toBe(false)
})

it('filled again with the same values, the box is not red any more', async () => {
  form = await make()
  await form.refuse('fee', 'Already there.')
  await act(async () => form.now.replaceState(Object.fromEntries(['campus', 'course', 'fee'].map((path) => [path, { value: 'first', initialValue: 'first', valid: true, passesCondition: true }]))))
  await wait(1000)
  expect(form.red('fee')).toBe(false)
  expect(form.now.modified).toBe(false)
})

describe.each([['draft', true], ['publish', false]])('a campus of another college, %s', (_, draft) => {
  const said = () => form.red('campus') || form.words()
  it.each(['campus', 'course'])('the words go when the %s is changed, and come only with a new refusal', async (path) => {
    form = await make()
    await form.choose(path, 'wrong')
    await wait(400)
    await form.refuse('campus', OTHER_COLLEGE, draft)
    await wait(1500)
    expect(said()).toBe(OTHER_COLLEGE)
    for (const value of ['right', 'wrong']) {
      await form.choose(path, value)
      expect(said(), `${value}, at once`).toBeNull()
      await wait(600)
      expect(said(), `${value}, later`).toBeNull()
    }
    await form.refuse('campus', OTHER_COLLEGE, draft)
    await wait(600)
    expect(said()).toBe(OTHER_COLLEGE)
  })
})
