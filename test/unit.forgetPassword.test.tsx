// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

// The part of the staff form that drops a saved password, with a fake admin panel around it.
const form = vi.hoisted(() => ({ saved: 0, fields: new Set<string>() }))
const dispatchFields = vi.hoisted(() => (action: { type: string; path: string }) => void (action.type === 'REMOVE' && form.fields.delete(action.path)))
vi.mock('@payloadcms/ui', () => ({ useDocumentInfo: () => ({ lastUpdateTime: form.saved }), useForm: () => ({ dispatchFields }) }))
const { ForgetPassword } = await import('../src/components/ForgetPassword')
const { Users } = await import('../src/collections/Users')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('a new password stays in the form until it is saved, then only the other fields do', async () => {
  const box = document.createElement('div')
  const root = createRoot(box)
  const draw = () => act(async () => root.render(<ForgetPassword />))
  await draw()
  for (let save = 1; save <= 2; save++) {
    for (const path of ['name', 'password', 'confirm-password']) form.fields.add(path)
    await draw() // typing, or a save that was refused
    expect([...form.fields]).toEqual(['name', 'password', 'confirm-password'])
    form.saved = save
    await draw()
    expect([...form.fields]).toEqual(['name'])
  }
  expect(box.innerHTML).toBe('')
  await act(async () => root.unmount())
})

it("is on one's own page and on a colleague's", () => {
  const field = Users.fields.find((f) => 'name' in f && f.name === 'forgetPassword')
  expect(field).toMatchObject({ type: 'ui', admin: { components: { Field: '/components/ForgetPassword#ForgetPassword' } } })
  expect(field!.admin).not.toHaveProperty('condition')
})
