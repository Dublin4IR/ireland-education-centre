'use client'

import { lazy, Suspense, type ComponentProps, type ComponentType } from 'react'

// What a public page draws only for somebody who is signed in. Loaded then and not before: a visitor would fetch 17 KB of the
// account forms for nothing. The code is split only when a browser part asks for it, so this cannot stand in SiteShell.tsx.
// A file that does not arrive (a weak line) leaves its part out: without the `catch` the whole page would be gone. "Your account"
// is a plain link, and Profile has a "Sign out" too.
const part = <P extends object>(load: () => Promise<ComponentType<P>>) =>
  lazy(() => load().catch((): ComponentType<P> => () => null).then((found) => ({ default: found })))
const Mine = part(() => import('../app/(frontend)/account/_lib/Form').then((m) => m.ForStudent))
const Out = part(() => import('../app/(frontend)/account/_lib/forms').then((m) => m.SignOut))

export const ForStudent = (props: ComponentProps<typeof Mine>) => (
  <Suspense>
    <Mine {...props} />
  </Suspense>
)
export const SignOut = () => (
  <Suspense>
    <Out />
  </Suspense>
)
