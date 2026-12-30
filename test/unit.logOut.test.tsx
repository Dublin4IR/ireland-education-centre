// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, expect, it, vi } from 'vitest'
import { sameAnswers } from '../src/applications/answers'
import { arrive, keepTyped, typedAt } from '../src/typed'

// The staff side of the text kept in a tab: Payload's menu is on every staff page, and its "Log out" ends the text.
const user = vi.hoisted(() => ({ id: 'ann' }))
vi.mock('@payloadcms/ui', () => ({ Button: () => null, Logout: () => <a href="#out">Log out</a>, toast: {}, useAuth: () => ({ user }), useConfig: () => ({ config: {} }) }))
const { LogOut } = await import('../src/components/SignOut')
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const draw = async () => {
  const box = document.body.appendChild(document.createElement('div'))
  await act(async () => createRoot(box).render(<LogOut />))
  return box.querySelector('a')!
}
beforeEach(() => {
  sessionStorage.clear()
  localStorage.clear()
  keepTyped(arrive('ann'), 'reply/s', { body: 'typed by Ann' })
})

it('the menu leaves the text of the same person, and "Log out" ends it', async () => {
  user.id = 'ann'
  const link = await draw()
  expect(typedAt(arrive('ann'), 'reply/s')).toEqual({ body: 'typed by Ann' })
  await act(async () => link.click())
  expect(sessionStorage.length).toBe(0)
})

it('any staff page opened by somebody else ends it', async () => {
  user.id = 'ben'
  await draw()
  expect(sessionStorage.length).toBe(0)
})

it('a page that shows a stored line break as the browser does showed the stored answer', () => {
  expect(sameAnswers({ note: 'a\nb', nationality: '' }, { note: 'a\r\nb' })).toBe(true)
  for (const page of [{ note: 'a b' }, {}, null, [], { note: ['a\nb'] }]) expect(sameAnswers(page, { note: 'a\r\nb' })).toBe(false)
  expect(sameAnswers({ qualificationYear: 2024 }, { qualificationYear: 2024 })).toBe(true)
})
