import { redirect } from 'next/navigation'
import type { AdminViewServerProps } from 'payload'
import { TOTPSetup, TOTPVerify } from 'payload-totp/rsc'
import { Children, cloneElement, type ReactElement, type ReactNode } from 'react'
import { askedAtLogin, safeBack } from '../staff/back'
import { LetTabOut, SignOut } from './SignOut'

// The add-on's two 2-step pages with our lines in them, and a way back that is checked. Registered under the add-on's own keys in
// src/payload.config.ts. Both of its pages are plain functions that give one box of lines, so ours go into the same box.
const page = (Page: typeof TOTPVerify | typeof TOTPSetup, path: string, props: AdminViewServerProps, beforeCode?: ReactNode) => {
  const { req } = props.initPageResult
  const back = safeBack(props.searchParams?.back)
  const asked = req.user && back === '/admin' ? askedAtLogin(req.headers.get('referer')) : back
  if (asked !== back) redirect(`/admin/${path}?back=${encodeURIComponent(asked)}`) // into the address, so that a reload keeps it
  const box = (Page as (props: object) => ReactNode)({ ...props, searchParams: { back } }) as ReactElement<{ children: ReactNode[] }>
  const [title, words, ...rest] = Children.toArray(box.props.children)
  return cloneElement(
    box,
    undefined,
    title,
    words,
    beforeCode,
    <LetTabOut>{rest}</LetTabOut>,
    <div>
      <p style={{ overflowWrap: 'anywhere' }}>You are signing in as {req.user?.email}.</p>
      <p>Lost your phone, or have a new one? Another Admin can reset your 2-step login.</p>
    </div>,
    <SignOut />,
  )
}

export const VerifyTotp = (props: AdminViewServerProps) => page(TOTPVerify, 'verify-totp', props)
export const SetupTotp = (props: AdminViewServerProps) =>
  page(
    TOTPSetup,
    'setup-totp',
    props,
    <p>
      <strong>Opened this page before? Delete the old IEC entry in your app and scan this code.</strong>
    </p>,
  )
