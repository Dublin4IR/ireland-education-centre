'use client'

import { JoinField } from '@payloadcms/ui'
import type { JoinFieldClientProps } from 'payload'
import { useEffect, useReducer } from 'react'
import { corrected } from './CorrectBirthDate'

// Payload's list of the steps, which it reads once. Read again after a correction of the birth date, without a reload of the
// page, which would lose a chosen but unsaved status.
export const HistoryField = (props: JoinFieldClientProps) => {
  const [times, again] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    corrected.addEventListener('done', again)
    return () => corrected.removeEventListener('done', again)
  }, [])
  return <JoinField key={times} {...props} />
}
