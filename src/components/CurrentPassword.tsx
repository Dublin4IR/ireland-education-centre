'use client'

import { PasswordField, useDocumentInfo, useField } from '@payloadcms/ui'
import { useEffect } from 'react'

// On one's own page only (the condition is in src/collections/Users.ts; the server asks for it in src/staff/rules.ts).
export const CurrentPassword = ({ path }: { path: string }) => {
  const { lastUpdateTime } = useDocumentInfo()
  const { setValue } = useField<string>({ path })
  useEffect(() => setValue('', true), [lastUpdateTime, setValue]) // empty again after each save
  return (
    <PasswordField
      autoComplete="current-password"
      field={{ name: 'currentPassword', label: 'Current password, to change your password or email' }}
      path={path}
      validate={() => true}
    />
  )
}
