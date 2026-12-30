'use client'

import { Button, Logout, toast, useAuth, useConfig } from '@payloadcms/ui'
import { useEffect, useRef, type ReactNode } from 'react'
import { arrive, forgetTyped, loginOf, signedOut } from '../typed'

// Who is here now, told by every staff page, also the two 2-step pages (src/typed.ts). Gives the time of the login.
const useArrive = () => {
  const { user } = useAuth()
  const [id, login] = [user?.id, loginOf(user)]
  useEffect(() => {
    if (id && arrive(String(id), login).old) window.location.reload()
  }, [id, login])
  return login
}

// On the two 2-step pages. Not `logOut` of Payload's useAuth: that says "done" also when the server did not answer, and the login
// would still be open.
export const SignOut = () => {
  const { config } = useConfig()
  const login = useArrive()
  const busy = useRef(false)
  const signOut = async () => {
    if (busy.current) return
    busy.current = true
    const res = await fetch(`${config.routes.api}/users/logout`, { method: 'POST', credentials: 'same-origin' }).catch(() => null)
    // 400: nobody is signed in any more.
    if (res?.ok || res?.status === 400) {
      signedOut(login)
      return location.replace(`${config.routes.admin}/login`)
    }
    busy.current = false
    toast.error('You are not signed out yet: the server did not answer. Try again.')
  }
  return (
    <Button buttonStyle="secondary" margin={false} onClick={signOut}>
      Sign out
    </Button>
  )
}

// Payload's own "Log out" in the menu of every staff page, which also ends the text kept in this tab (src/typed.ts). An ended login
// does not come through here, so it keeps the text for the same person. Somebody else who signs in ends it.
// The other staff tabs leave by themselves: Payload tells them.
export const LogOut = () => {
  useArrive()
  return (
    <span style={{ display: 'contents' }} onClickCapture={forgetTyped}>
      <Logout />
    </span>
  )
}

// The add-on's code boxes swallow every key that is no digit, Tab too, so the keyboard could not get out of them to the button.
export const LetTabOut = ({ children }: { children: ReactNode }) => (
  <div style={{ display: 'contents' }} onKeyDownCapture={(e) => e.key === 'Tab' && e.stopPropagation()}>
    {children}
  </div>
)
