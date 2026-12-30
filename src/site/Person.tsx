'use client'

import { lazy, Suspense, type ComponentProps } from 'react'

// What a public page draws only for somebody who is signed in. Loaded then and not before: a visitor would fetch 17 KB of the
// account forms for nothing. The code is split only when a browser part asks for it, so this cannot stand in SiteShell.tsx.
const Mine = lazy(() => import('../app/(frontend)/account/_lib/Form').then((m) => ({ default: m.ForStudent })))
const Out = lazy(() => import('../app/(frontend)/account/_lib/forms').then((m) => ({ default: m.SignOut })))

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
