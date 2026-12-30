import { Window } from 'happy-dom'
import type { ReactNode } from 'react'
import { expect, it, vi } from 'vitest'

// The account forms come in files of their own on a public page (src/site/Person.tsx). A weak line can lose one.
const lost = vi.hoisted(() => () => {
  throw new Error('the file did not arrive')
})
vi.mock('../src/app/(frontend)/account/_lib/Form', lost)
vi.mock('../src/app/(frontend)/account/_lib/forms', lost)

it('a public page stays when the files for a signed-in person do not arrive', async () => {
  const window = new Window({ url: 'http://localhost:3000/courses' })
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  const { createRoot } = (await import('react-dom/client')) as unknown as {
    createRoot: (at: unknown, on: { onUncaughtError: () => void }) => { render: (page: ReactNode) => void; unmount: () => void }
  }
  const { ForStudent, SignOut } = await import('../src/site/Person')
  const failed = vi.fn()
  const root = createRoot(window.document.body, { onUncaughtError: failed })
  root.render(
    <>
      <ForStudent id="student-a" login={1} site />
      <SignOut />
      <h1>Courses</h1>
    </>,
  )
  await vi.waitFor(() => expect(window.document.body.textContent).toBe('Courses'))
  for (const file of ['Form', 'forms']) await expect(import(`../src/app/(frontend)/account/_lib/${file}.tsx`)).rejects.toThrow()
  await new Promise((done) => setTimeout(done, 700)) // React shows what comes after a wait only every 300 ms
  expect(failed).not.toHaveBeenCalled()
  expect(window.document.body.textContent).toBe('Courses')
  root.unmount()
  await window.happyDOM.close()
  vi.unstubAllGlobals()
})
