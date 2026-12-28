'use client'

import { useDocumentInfo, useForm } from '@payloadcms/ui'
import { useEffect } from 'react'

// Shows nothing. Payload keeps a new password in the form after it is saved and the boxes are closed, and sends it again
// with the next save: that would sign the person out again, or put this password back over a newer one.
export const ForgetPassword = () => {
  const { lastUpdateTime } = useDocumentInfo()
  const { dispatchFields } = useForm()
  useEffect(() => {
    for (const path of ['password', 'confirm-password']) dispatchFields({ type: 'REMOVE', path })
  }, [lastUpdateTime, dispatchFields])
  return null
}
