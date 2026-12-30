'use client'

import { useAllFormFields, useForm, useFormProcessing, useFormSubmitted } from '@payloadcms/ui'
import { useEffect, useLayoutEffect, useRef } from 'react'

type Fields = ReturnType<ReturnType<typeof useForm>['getFields']>

// Shows nothing. After a refused save Payload counts the form as unchanged: the button goes grey until something is typed,
// so nobody can sign in again and save, and leaving the page loses the text without a warning.
// Payload looks at the form 250 ms after it moved, and when it counts as changed by then, asks the server for it again. That
// answer knows no refusal and takes the red off the box. So with a red box this waits until Payload has looked.
// An answer asked for before the refusal can still come after it: then this puts the red back, as long as nothing was changed.
// ponytail: a fixed wait. For half a second leaving does not warn and the button may be grey. If a Payload upgrade looks later
// than this, the red goes again: test/unit.refusedBox.test.tsx fails then.
const LOOKED = 500

export const KeepUnsaved = () => {
  const [fields] = useAllFormFields()
  const { dispatchFields, getFields, setModified } = useForm()
  const processing = useFormProcessing()
  const submitted = useFormSubmitted() // still true when the answer is in: it was refused
  const refused = useRef<{ fields: Fields; errors: { message: string; path: string }[] } | null>(null)

  useEffect(() => {
    if (!submitted || processing) return
    const now = getFields()
    const red = Object.entries(now).filter(([, field]) => field.valid === false)
    if (!red.length) return setModified(true)
    refused.current = { fields: now, errors: red.flatMap(([path, { errorMessage }]) => (errorMessage ? [{ message: errorMessage, path }] : [])) }
    return () => void (refused.current = null)
  }, [getFields, processing, setModified, submitted])

  // Before the page is painted, so nobody sees the red blink.
  useLayoutEffect(() => {
    if (!refused.current) return
    const { errors, fields: then } = refused.current
    const now = getFields()
    if (Object.keys(then).some((path) => now[path]?.value !== then[path].value)) return void (refused.current = null)
    // Payload leaves the words in a box that it takes the red off. Without them the form was filled again: nothing is refused.
    const lost = errors.filter(({ message, path }) => now[path]?.valid !== false && now[path]?.errorMessage === message)
    if (lost.length) {
      setModified(false) // else Payload asks for the form again, and so on for ever
      dispatchFields({ type: 'ADD_SERVER_ERRORS', errors: lost })
    }
  }, [dispatchFields, fields, getFields, setModified])

  // No longer red: changed by the person, so it counts as changed already, or filled again by Payload, so it is not.
  useEffect(() => {
    if (!submitted || processing) return
    const timer = setTimeout(() => Object.values(getFields()).some((field) => field.valid === false) && setModified(true), LOOKED)
    return () => clearTimeout(timer)
  }, [fields, getFields, processing, setModified, submitted])
  return null
}
