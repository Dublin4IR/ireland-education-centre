'use client'

import { DatePicker, useField, withCondition } from '@payloadcms/ui'
import type { DateFieldClientProps } from 'payload'
import { useState } from 'react'
import { DATE_EXAMPLE, DATE_FORMAT, HOW_DATE, readTyped } from '../facts/dateFormat'
import { Box, refusedText, type Refused } from './Box'

type Changed = { type?: string; target?: unknown } | undefined

// Payload's date box, which quietly goes back to the old date when it cannot read what was typed. Here the text stays and
// is refused with words. The ways a date can be typed are in src/facts/dateFormat.ts.
export const DateBox = withCondition(({ field, path: at, readOnly }: DateFieldClientProps) => {
  const { disabled, path, setValue, showError, value } = useField<string | Refused | null>({ potentiallyStalePath: at })
  const [typing, setTyping] = useState(false)
  const wrong = refusedText(value)
  const locked = Boolean(readOnly || disabled)
  // Runs first; when the picker can read the text, its own change follows at once and puts the date in its place.
  const typed = (event: Changed) => {
    if (event?.type !== 'change' || !(event.target instanceof HTMLInputElement)) return // a day picked by mouse or key
    setTyping(true)
    const { value: text } = event.target
    setValue(text.trim() ? (readTyped(text) ?? { typed: text }) : null)
  }
  return (
    <Box field={field} path={path} kind="date-time-field" locked={locked} showError={showError || (wrong !== null && !typing)} onBlur={() => setTyping(false)} message={wrong === null ? undefined : HOW_DATE}>
      <DatePicker
        displayFormat={DATE_FORMAT.displayFormat}
        placeholder={DATE_EXAMPLE}
        readOnly={locked}
        value={wrong === null ? (value as string) : undefined}
        onChange={(day: Date | null) => setValue(day?.toISOString() ?? null)}
        overrides={{ ...DATE_FORMAT.overrides, allowSameDay: true, value: wrong ?? undefined, onChangeRaw: typed } as never}
      />
    </Box>
  )
})
