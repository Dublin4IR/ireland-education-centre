'use client'

import { Button, useConfig } from '@payloadcms/ui'
import { useEffect, useRef, useState } from 'react'
import { correctionError, dayInLetters } from '../accounts/rules'
import { BirthDateBoxes, typedDay } from '../app/(frontend)/account/_lib/BirthDateBoxes'

export const corrected = new EventTarget() // HistoryField listens
const NO_ANSWER = 'No answer came. The date may have been corrected all the same: reload the page and look before you try again.'

// For an Admin, in place of the date alone (B4). Payload's own form is around it, so it is no form and has no submit button.
// It does not refresh the page after it worked: Payload would then put a chosen but unsaved status back.
export const CorrectBirthDate = ({ id, day }: { id: string; day: string }) => {
  const { config } = useConfig()
  const boxes = useRef<HTMLDivElement>(null)
  const busy = useRef(false)
  const [done, setDone] = useState({ from: '', to: '' })
  const [error, setError] = useState({ text: '' }) // about the date in the boxes
  const [said, setSaid] = useState('')
  const now = done.from === day ? done.to : day // until the server draws this again
  useEffect(() => {
    if (error.text) boxes.current?.querySelector('input')?.focus()
  }, [error])

  const correct = async () => {
    if (busy.current || !boxes.current) return
    const all = [...boxes.current.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')]
    const to = typedDay((name) => all.find((box) => box.name === name)?.value)
    const wrong = correctionError(to, now)
    setError({ text: wrong ?? '' })
    setSaid('')
    if (wrong || !window.confirm(`Correct the date of birth from ${dayInLetters(now)} to ${dayInLetters(to)}?`)) return
    busy.current = true
    setSaid('Sending...')
    const res = await fetch(`${config.routes.api}/applications/${id}/birth-date`, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dateOfBirth: to, was: now }),
    }).catch(() => null)
    const answer = await res?.json().catch(() => null)
    busy.current = false
    // An answer without words of ours came from something in between.
    const words = res?.ok ? answer?.message : answer?.errors?.[0]?.message
    setSaid(words ?? NO_ANSWER)
    if (!res?.ok || !words) return
    setDone({ from: day, to })
    for (const box of all) box.value = ''
    corrected.dispatchEvent(new Event('done'))
  }

  return (
    <>
      <p>{dayInLetters(now)}</p>
      <div
        ref={boxes}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || (event.target as HTMLElement).tagName !== 'INPUT') return
          event.preventDefault() // or it saves the application
          void correct()
        }}
      >
        <BirthDateBoxes error={error.text} />
      </div>
      <Button type="button" buttonStyle="secondary" onClick={correct}>
        Correct the date
      </Button>
      <p role="status">{said}</p>
    </>
  )
}
