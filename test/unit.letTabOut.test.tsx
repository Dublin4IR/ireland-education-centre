// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { LetTabOut } from '../src/components/SignOut'

vi.mock('@payloadcms/ui', () => ({ Button: () => null, toast: {}, useConfig: () => ({}) }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('Tab leaves a box that swallows every key; the other keys stay with the box', async () => {
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  await act(async () => root.render(<LetTabOut><input onKeyDown={(e) => e.preventDefault()} /></LetTabOut>))
  const swallowed = (key: string) => !box.querySelector('input')!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  expect([swallowed('Tab'), swallowed('x'), swallowed('1')]).toEqual([false, true, true])
  await act(async () => root.unmount())
})
