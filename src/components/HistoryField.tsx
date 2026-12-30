'use client'

import { JoinField, useFormFields } from '@payloadcms/ui'
import type { JoinFieldClientProps } from 'payload'
import { useEffect, useReducer } from 'react'
import { corrected } from './CorrectBirthDate'

// Payload's list of the steps, which it reads once. Read again after a correction of the birth date and after a saved change of
// status, without a reload of the page, which would lose a chosen but unsaved status.
export const HistoryField = (props: JoinFieldClientProps) => {
  const [times, again] = useReducer((n: number) => n + 1, 0)
  const saved = useFormFields(([fields]) => fields?.loadedStatus?.value) // a save brings the new one, a choice alone does not
  useEffect(() => {
    corrected.addEventListener('done', again)
    return () => corrected.removeEventListener('done', again)
  }, [])
  return <JoinField key={`${times} ${saved}`} {...props} />
}
