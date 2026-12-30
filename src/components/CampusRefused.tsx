'use client'

import { useField, useFormFields } from '@payloadcms/ui'
import { useEffect, useRef } from 'react'
import { OTHER_COLLEGE } from '../facts/words'

// Payload turns no box red when a draft is refused, only when a publish is. This says it at the campus box then too.
// Payload also keeps the words of a refusal in the form for good. They are about this campus with this course, so a change of
// either takes them out, and the red with them.
export const CampusRefused = ({ path }: { path: string }) => {
  const { errorMessage, showError, value: campus } = useField({ path })
  const course = useFormFields(([fields]) => fields.course?.value)
  const dispatch = useFormFields(([, change]) => change)
  const refused = errorMessage === OTHER_COLLEGE
  const seen = useRef({ campus, course })
  useEffect(() => {
    if (seen.current.campus === campus && seen.current.course === course) return
    seen.current = { campus, course }
    if (refused) dispatch({ type: 'UPDATE', path, errorMessage: undefined, valid: true })
  }, [campus, course, dispatch, path, refused])
  if (showError || !refused) return null
  return (
    <p role="alert" style={{ color: 'var(--theme-error-600)', margin: '0.5rem 0 0' }}>
      {errorMessage}
    </p>
  )
}
