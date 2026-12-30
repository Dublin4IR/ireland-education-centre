'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { MAX_BODY, messageError } from '../messages/rules'
import { arrive, dropSent, hereOn, keepTyped, onLook, typedAt, type Page } from '../typed'

const TEXT = {
  kept: 'What you typed here before is in the box again. Look at the messages first: it may have been sent. If it is not there, it is not sent yet.',
  closed: 'Somebody else has signed in on this browser. Nothing in this box is kept or sent any more. Copy what you typed, then reload this page.',
  out: 'You signed out in this browser. Sign in again in a new tab, then go on here. Your text stays here.',
  used: 'Used',
  atMost: `At most ${MAX_BODY.toLocaleString('en')} characters.`,
}

// The box of the staff reply, inside an ActionForm. What is typed is kept in this tab for this member of staff at this student
// (src/typed.ts) until the form is emptied, which is when it was sent. A wrong text is refused by the browser, in the server's words.
// `newest`: the newest message from IEC on the page. `login`: loginOf() this member of staff.
export const ReplyBox = ({ me, login, student, label, newest }: { me: string; login?: number; student: string; label: string; newest?: string }) => {
  const box = useRef<HTMLTextAreaElement>(null)
  const page = useRef<Page>(undefined)
  const here = useSyncExternalStore(onLook, () => hereOn(page.current), () => 'mine' as const)
  const [used, setUsed] = useState(0)
  const [back, setBack] = useState(false)
  const place = `reply/${student}`
  const look = (value: string) => {
    setUsed(value.length)
    if (!value.trim()) setBack(false)
    box.current?.setCustomValidity((value && messageError(value)) || '') // empty: `required` says it
  }
  const typed = (value: string) => {
    keepTyped(page.current, place, value.trim() ? { body: value } : {})
    look(value)
  }
  useEffect(() => {
    const field = box.current!
    page.current = arrive(me, login)
    if (page.current.old) return window.location.reload()
    dropSent(page.current, place, newest)
    const { body } = typedAt(page.current, place)
    if (body && !field.value) {
      field.value = body
      setBack(true)
    }
    typed(field.value) // also what was typed before the scripts were ready
    const leave = (event: BeforeUnloadEvent) => {
      if (field.value.trim()) event.preventDefault()
    }
    const emptied = () => typed('')
    // Before the form hears of it.
    const refuse = (event: Event) => {
      if (hereOn(page.current) === 'mine') return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('beforeunload', leave)
    field.form?.addEventListener('reset', emptied)
    field.form?.addEventListener('submit', refuse)
    return () => {
      window.removeEventListener('beforeunload', leave)
      field.form?.removeEventListener('reset', emptied)
      field.form?.removeEventListener('submit', refuse)
    }
    // Once: another person or student is another box (`key`).
  }, [])
  useEffect(() => {
    if (here !== 'mine' && !box.current!.value.trim()) window.location.reload()
  }, [here])
  return (
    <>
      {here !== 'mine' && <p role="alert">{TEXT[here]}</p>}
      <div role="status">{back && <p>{TEXT.kept}</p>}</div>
      <p>
        <label>
          {label}
          <br />
          <textarea ref={box} name="body" autoComplete="off" rows={6} cols={60} required readOnly={here !== 'mine'} aria-describedby="reply-limit" style={{ maxWidth: '100%' }} onInput={(event) => typed(event.currentTarget.value)} />
        </label>
        <br />
        {/* Only the limit is tied to the box: a number that changes at every key must not be read out. */}
        {TEXT.used}: {used.toLocaleString('en')}. <span id="reply-limit">{TEXT.atMost}</span>
      </p>
    </>
  )
}
