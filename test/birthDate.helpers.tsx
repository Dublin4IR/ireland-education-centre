import config from '@payload-config'
import { createLocalReq, handleEndpoints, type Payload } from 'payload'
import { Fragment, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Browser } from './http'

// A date of birth as people meet it: three boxes found by their labels, and what staff see on the page of an application.

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
// '2000-04-03' as a page shows it: "3 April 2000".
export const inLetters = (day: string) => `${Number(day.slice(8))} ${MONTHS[Number(day.slice(5, 7)) - 1]} ${day.slice(0, 4)}`

type Control = HTMLInputElement | HTMLSelectElement
const words = (el: Element, ids: string | null) => (ids ?? '').split(/\s+/).map((id) => (id && el.ownerDocument.getElementById(id)?.textContent) || '').join(' ')
const labelOf = (el: Element) => [words(el, el.getAttribute('aria-labelledby')), el.getAttribute('aria-label') ?? '', el.id && el.ownerDocument.querySelector(`label[for="${el.id}"]`)?.textContent, el.closest('label')?.textContent].filter(Boolean).join(' ')
export const describedBy = (el: Element) => words(el, el.getAttribute('aria-describedby'))

export const boxes = (root: Element) => {
  const all = [...root.querySelectorAll('input:not([type=hidden]), select')] as Control[]
  const find = (what: string) => {
    const found = all.filter((el) => new RegExp(`\\b${what}\\b`, 'i').test(labelOf(el)))
    if (found.length !== 1) throw new Error(`${found.length} boxes with the label "${what}": ${root.innerHTML.slice(0, 2000)}`)
    return found[0]
  }
  return { day: find('day'), month: find('month'), year: find('year') }
}
// What holds the three boxes together for a screen reader.
export const groupOf = (el: Element) => {
  const group = el.closest('fieldset, [role=group]')
  if (!group) throw new Error('the three boxes are in no group')
  return { group, name: [group.querySelector('legend')?.textContent, labelOf(group)].filter(Boolean).join(' ') }
}

// As a person's typing reaches React, whether the box keeps its own value or React does.
export const put = (el: Control, value: string) => {
  const view = el.ownerDocument.defaultView as unknown as { Event: typeof Event }
  let proto = Object.getPrototypeOf(el) as object
  while (!Object.hasOwn(proto, 'value')) proto = Object.getPrototypeOf(proto)
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  for (const type of ['input', 'change']) el.dispatchEvent(new view.Event(type, { bubbles: true }))
}
// `month`: its number, or '' for none. Chosen by its name, as a person does.
export const putDate = (root: Element, { day, month, year }: { day: string; month: number | ''; year: string }) => {
  const box = boxes(root)
  const name = month === '' ? '' : MONTHS[month - 1]
  const option = 'options' in box.month && name ? [...box.month.options].find((o) => o.textContent!.trim() === name) : undefined
  if ('options' in box.month && name && !option) throw new Error(`no month "${name}" to choose: ${box.month.textContent}`)
  put(box.month, option ? option.value : name)
  put(box.day, day)
  put(box.year, year)
}
export const putDay = (root: Element, day: string) => putDate(root, { day: String(Number(day.slice(8))), month: Number(day.slice(5, 7)), year: day.slice(0, 4) })

// ---- What staff see on the page of one application ----

// The admin panel around the staff view: what our own parts use of it. A test file that draws the view starts with
// vi.mock('@payloadcms/ui', async () => (await import('./birthDate.helpers')).panel)
export const page = { id: '', toasts: [] as string[] }
type ButtonProps = { children: ReactNode; onClick?: () => void; disabled?: boolean; type?: 'button' | 'submit' }
export const panel = {
  Button: ({ children, onClick, disabled, type = 'button' }: ButtonProps) => <button type={type} onClick={onClick} disabled={disabled}>{children}</button>,
  toast: { success: (text: string) => void page.toasts.push(text), error: (text: string) => void page.toasts.push(text) },
  useConfig: () => ({ config: { routes: { api: '/api', admin: '/admin' } } }),
  useFormFields: () => undefined,
  useDocumentInfo: () => ({ id: page.id }),
  withCondition: (Component: unknown) => Component,
}

const files = import.meta.glob<Record<string, ComponentType<never>>>('../src/**/*.tsx')
type Place = string | { path: string; exportName?: string; clientProps?: object; serverProps?: object }
type Field = { name?: string; type: string; admin?: { components?: { Field?: Place } } }

// The fields the page had before. A new one with a component of its own is the staff view of the date, whatever its name.
const BEFORE = ['status', 'loadedStatus', 'statusNote', 'student', 'offering', 'studentName', 'studentEmail', 'partnerName', 'courseTitle', 'campusName', 'intakeMonth', 'intakeYear', 'answers', 'submittedAt', 'closedAt', 'outcome', 'papersDeletedAt', 'history', 'createdAt', 'updatedAt']
export const staffFields = (payload: Payload) =>
  (payload.collections.applications.config.fields as Field[]).flatMap((field) => {
    const place = field.admin?.components?.Field
    return place && !BEFORE.includes(field.name ?? '') ? [{ field, place }] : []
  })

// Drawn as Payload draws it: called with the props that `renderField` gives (node_modules/@payloadcms/ui/dist/forms/fieldSchemasToFormState).
// `data` and `id` come from the browser there (`buildFormState`), so a test may send others.
export const staffView = async (payload: Payload, user: object | null, id: string, data?: object): Promise<ReactNode> => {
  const fields = staffFields(payload)
  if (!fields.length) throw new Error('no field of our own on the page of an application shows the date of birth')
  const doc = data ?? (await payload.findByID({ collection: 'applications', id, depth: 0, overrideAccess: true }))
  const req = await createLocalReq({ user: user as never }, payload)
  const drawn: ReactNode[] = []
  for (const { field, place } of fields) {
    const { path, exportName, clientProps, serverProps } = typeof place === 'string' ? { path: place, exportName: undefined, clientProps: {}, serverProps: {} } : place
    const [file, name] = path.split('#')
    const Component = (await files[`../src${file.replace(/\.tsx$/, '')}.tsx`]())[exportName ?? name ?? 'default'] as unknown as (props: object) => Promise<ReactNode>
    drawn.push(
      await Component({
        id, data: doc, siblingData: doc, collectionSlug: 'applications', operation: 'update', payload, req, user, i18n: req.i18n, permissions: true, readOnly: false,
        field, path: field.name ?? '', schemaPath: `applications.${field.name ?? ''}`, value: undefined, ...clientProps, ...serverProps,
      }),
    )
  }
  return drawn.map((node, i) => <Fragment key={i}>{node}</Fragment>)
}
export const staffHtml = async (...args: Parameters<typeof staffView>) => renderToStaticMarkup(await staffView(...args)).replace(/<!-- -->/g, '')

// A staff member as Payload gives them to a component. `verified`: 2-step was passed.
export const asUser = async (payload: Payload, id: string, verified = true) => ({
  ...(await payload.findByID({ collection: 'users', id, depth: 0 })),
  collection: 'users' as const,
  _strategy: verified ? 'totp' : 'local-jwt',
})

// A GET as that person, not checked against openapi.json: `?select=` and `?depth=` give other shapes.
export const get = async (as: Browser, path: string) => {
  const res = await as.visit(() => handleEndpoints({ config, request: new Request(`http://localhost/api${path}`, { headers: as.headers() }) }))
  return { status: res.status, text: await res.text() }
}

// ---- The correction ----

export const NOTE = 'Date of birth corrected'
export const pathOf = (application: string) => `/applications/${application}/birth-date`
export const correct = (as: Browser, application: string, was: unknown, dateOfBirth: unknown) => as.send('POST', pathOf(application), { dateOfBirth, was })
export const dayOf = async (payload: Payload, account: string): Promise<string | undefined> =>
  (await payload.db.pool.query(`SELECT to_char(date_of_birth AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI') AS day FROM accounts WHERE id = $1`, [account])).rows[0]?.day?.replace(' 00:00', '')
export const corrections = async (payload: Payload, application: string) =>
  (await payload.db.pool.query('SELECT from_status, to_status, by_user_id, by_account_id, note FROM application_events WHERE application_id = $1 AND note = $2 ORDER BY created_at', [application, NOTE])).rows
