'use client'

import { Button, useConfig } from '@payloadcms/ui'
import { useRef, useState } from 'react'

const NO_ANSWER = 'No answer came. The file may have been deleted all the same: reload the page and look before you try again.'

// Payload's own form is around it, so it is no form and has no submit button. The site tells the student nothing.
export const DeleteFile = ({ id, file, name, student }: { id: string; file: string; name: string; student: string }) => {
  const { routes } = useConfig().config
  const busy = useRef(false)
  const [said, setSaid] = useState('')
  const remove = async () => {
    if (busy.current || !window.confirm(`Delete "${file}" of ${name}? It cannot be brought back. Write to the student why: the site does not tell them.`)) return
    busy.current = true
    setSaid('Deleting...')
    const res = await fetch(`${routes.api}/student-documents/${id}/delete`, {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: '{}',
    }).catch(() => null)
    const answer = await res?.json().catch(() => null)
    busy.current = false
    // An answer without words of ours came from something in between.
    const words = res?.ok ? answer?.message : answer?.errors?.[0]?.message
    if (res?.ok && words) return window.location.assign(`${routes.admin}/collections/student-documents?file=deleted&student=${student}`)
    setSaid(words ?? NO_ANSWER)
  }
  return (
    <>
      <Button type="button" buttonStyle="secondary" onClick={remove}>
        Delete this file
      </Button>
      <p role="status">{said}</p>
    </>
  )
}
