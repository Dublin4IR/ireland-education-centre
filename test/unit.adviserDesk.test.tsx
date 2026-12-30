// @vitest-environment happy-dom
import { act, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { plain } from '../src/applications/label'
import { ActionForm, ActionResult } from '../src/components/ActionForm'
import { ApplicationBox } from '../src/components/ApplicationBox'
import { BackAgain } from '../src/components/BackAgain'
import { DeleteFile } from '../src/components/DeleteFile'
import { HistoryField } from '../src/components/HistoryField'

// The Adviser's screens in the browser, with a server that is played (A2, A3, A4, C4).
const { fields, page, refresh, reads } = vi.hoisted(() => ({ page: { id: undefined as string | undefined, setValue: vi.fn() }, fields: { loadedStatus: { value: 'sent_to_iec' } }, refresh: vi.fn(), reads: vi.fn() }))
vi.mock('next/navigation', () => ({ usePathname: () => '/admin/collections/applications', useRouter: () => ({ refresh }) }))
vi.mock('@payloadcms/ui', async () => {
  const { useEffect } = await import('react')
  return {
    Button: ({ children, disabled, onClick }: { children: string; disabled?: boolean; onClick: () => void }) => <button type="button" disabled={disabled} onClick={onClick}>{children}</button>,
    FieldLabel: ({ label }: { label: string }) => <span>{label}</span>,
    ReactSelect: ({ filterOption, onChange, onInputChange, options }: { filterOption: (option: object, typed: string) => boolean; onChange: (one: object) => void; onInputChange: (typed: string) => void; options: { label: string; value: string }[] }) => (
      <>
        <input onInput={(event) => onInputChange((event.target as HTMLInputElement).value)} />
        {options.filter((one) => filterOption(one, 'Muller')).map((one) => <button key={one.value} type="button" onClick={() => onChange(one)}>{one.label}</button>)}
      </>
    ),
    RelationshipField: () => <p>Payload&apos;s own box</p>,
    useDocumentInfo: () => ({ id: page.id }),
    useField: () => ({ setValue: page.setValue }),
    JoinField: () => {
      useEffect(() => void reads(), [])
      return null
    },
    useConfig: () => ({ config: { routes: { admin: '/admin', api: '/api' } } }),
    useFormFields: (pick: (form: [object]) => unknown) => pick([fields]),
  }
})
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let box: HTMLElement
let root: Root
let answer: () => Promise<Response>
const fetched = vi.fn((url: string, init: RequestInit) => (void [url, init], answer()))
beforeEach(() => {
  vi.stubGlobal('fetch', fetched)
  fetched.mockClear()
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})
const show = (node: ReactNode) => act(async () => root.render(node))

describe('names without accents (A3)', () => {
  it.each([
    ['Müller', 'muller'], ['MÜLLER', 'muller'], ['Mu\u0308ller', 'muller'], ['José', 'jose'], ['Seán Ó Briain', 'sean o briain'], ['Strauß', 'strauss'], ['STRAUẞ', 'strauss'], ['Sørensen', 'sorensen'],
    ['Wałęsa', 'walesa'], ['Nguyễn Đức', 'nguyen duc'], ['İnci Yıldız', 'inci yildiz'], ['Muller', 'muller'], ["O'Brien", "o'brien"],
  ])('%s is %s', (name, bare) => expect(plain(name)).toBe(bare))
  it.each(['রহিম উদ্দিন', '王小明', 'مُحَمَّد', 'Андрей', '김철수'])('%s keeps every mark', (name) => expect(plain(name)).toBe(name.normalize('NFC').toLowerCase()))
})

describe('the result of a staff action (C4)', () => {
  const top = () => box.querySelector('#top')!.textContent
  const press = (n: number) => act(async () => void box.querySelectorAll('form')[n].dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
  beforeEach(() => show(<><div id="top"><ActionResult /></div><ActionForm path="/a" button="A" top /><ActionForm path="/b" button="B" top /></>))

  it('stands once, at the top, and takes the place of the one before', async () => {
    answer = async () => Response.json({ message: 'Booked for Ann.' })
    await press(0)
    expect(top()).toBe('Booked for Ann.')
    expect(box.textContent!.match(/Booked for Ann\./g)).toHaveLength(1)
    answer = async () => Response.json({ message: 'Withdrawn.' })
    await press(1)
    expect(top()).toBe('Withdrawn.')
    expect(box.textContent).not.toContain('Booked')
  })
  it('stays when its form goes, and the place is there before the words, or nothing reads them out', async () => {
    expect(box.querySelectorAll('#top [role=status]')).toHaveLength(1)
    let done!: (res: Response) => void
    answer = () => new Promise((resolve) => (done = resolve))
    await press(0)
    await show(<><div id="top"><ActionResult /></div></>)
    await act(async () => done(Response.json({ message: 'Cancelled for Ann.' })))
    expect(top()).toBe('Cancelled for Ann.')
  })
  it('a refusal stands at its own form, and no older success stays above it', async () => {
    answer = async () => Response.json({ message: 'Booked for Ann.' })
    await press(0)
    answer = async () => Response.json({ errors: [{ message: 'Just taken.' }] }, { status: 409 })
    await press(1)
    expect(top()).toBe('')
    expect(box.querySelectorAll('form')[1].textContent).toContain('Just taken.')
  })
})

describe('deleting a file (A2)', () => {
  const assign = vi.fn()
  const ask = vi.fn((text: string) => Boolean(text))
  const press = () => act(async () => box.querySelector('button')!.click())
  beforeEach(async () => {
    vi.spyOn(window.location, 'assign').mockImplementation(assign)
    window.confirm = ask as never
    assign.mockClear()
    ask.mockClear()
    await show(<DeleteFile id="7" file="Passport.pdf" name="Ann" student="s1" />)
  })
  it('asks once, with the file, the student, that it is final, and to write why', async () => {
    answer = async () => Response.json({ message: 'The file was deleted.' })
    await press()
    expect(ask).toHaveBeenCalledTimes(1)
    for (const words of ['Passport.pdf', 'Ann', 'cannot be brought back', 'Write to the student']) expect(ask.mock.calls[0][0]).toContain(words)
    expect(fetched.mock.calls.map(([url, init]) => [url, init.method])).toEqual([['/api/student-documents/7/delete', 'POST']])
    expect(assign).toHaveBeenCalledWith('/admin/collections/student-documents?file=deleted&student=s1')
  })
  it('"No" sends nothing', async () => {
    ask.mockReturnValueOnce(false)
    await press()
    expect(fetched).not.toHaveBeenCalled()
  })
  it.each([
    ['a refusal keeps its words', async () => Response.json({ errors: [{ message: 'Not found.' }] }, { status: 404 }), 'Not found.'],
    ['no answer: look first', async () => Promise.reject(new TypeError('x')), 'No answer came'],
  ])('%s, and the page stays', async (_, how, words) => {
    answer = how
    await press()
    expect(box.querySelector('[role=status]')!.textContent).toContain(words)
    expect(assign).not.toHaveBeenCalled()
  })
})

it('the history is read again after a saved change of status, and not before (A4)', async () => {
  const props = {} as Parameters<typeof HistoryField>[0]
  reads.mockClear()
  await show(<HistoryField {...props} />)
  await show(<HistoryField {...props} />)
  expect(reads).toHaveBeenCalledTimes(1)
  fields.loadedStatus = { value: 'offer' }
  await show(<HistoryField {...props} />)
  expect(reads).toHaveBeenCalledTimes(2)
})

it('Back to an entry that Next leaves alone loads the page of the address; a link inside the page does not (A6)', async () => {
  const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined)
  const go = (path: string, state: unknown) => {
    window.history.replaceState(state, '', path)
    window.dispatchEvent(new PopStateEvent('popstate', { state }))
  }
  await show(<BackAgain>page</BackAgain>)
  expect(box.textContent).toBe('page')
  ;(window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:3000/')
  go('/admin/collections/applications#top', null)
  go('/admin/collections/messages', { __NA: true })
  expect(reload).not.toHaveBeenCalled()
  go('/admin/collections/messages?student=1', null)
  expect(reload).toHaveBeenCalledTimes(1)
})

it('the box for an application shows what the server found, asks with the name in the body, and hands on the choice (A3)', async () => {
  const props = { field: { label: 'Application' }, path: 'application' } as unknown as Parameters<typeof ApplicationBox>[0]
  answer = async () => Response.json({ docs: [{ id: 'a1', label: 'Zoë Müller, BA Business' }] })
  await show(<ApplicationBox {...props} />)
  await act(async () => {
    const input = box.querySelector('input')!
    input.value = 'Muller'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((done) => setTimeout(done, 400))
  })
  expect(fetched).toHaveBeenCalledTimes(1) // only once the typing rests
  const [url, init] = fetched.mock.calls[0]
  expect(url).toBe('/api/applications')
  expect(new URLSearchParams(String(init.body)).get('where[label][like]')).toBe('Muller')
  await act(async () => box.querySelector('button')!.click())
  expect(page.setValue).toHaveBeenCalledWith('a1')
  page.id = 'f1'
  await show(<ApplicationBox key="there" {...props} />)
  expect(box.textContent).toBe("Payload's own box")
})
