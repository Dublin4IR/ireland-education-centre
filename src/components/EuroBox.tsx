'use client'

import { FieldDiffContainer, getHTMLDiffComponents, useField, useTranslation, withCondition } from '@payloadcms/ui'
import type { DefaultCellComponentProps, FieldDiffClientProps, NumberFieldClientProps } from 'payload'
import { useState } from 'react'
import { centsToEuro, euroToCents, HOW_EURO } from '../facts/money'
import { Box, refusedText, type Refused } from './Box'

const shown = (cents: unknown) => (typeof cents === 'number' ? centsToEuro(cents) : '')

// A fee: euro on the screen, whole cents in the form and in what a save sends.
export const EuroBox = withCondition(({ field, path: at, readOnly }: NumberFieldClientProps) => {
  const { disabled, path, setValue, showError, value } = useField<number | Refused | null>({ potentiallyStalePath: at })
  const [typing, setTyping] = useState<string | null>(null)
  const wrong = refusedText(value)
  const locked = Boolean(readOnly || disabled)
  const change = (text: string) => {
    setTyping(text)
    setValue(text.trim() ? (euroToCents(text) ?? { typed: text }) : null)
  }
  // Until the box is left it shows what is typed, unless a save or a restore put another amount in meanwhile.
  const text = wrong ?? (typing !== null && euroToCents(typing) === (value ?? null) ? typing : shown(value))
  return (
    <Box field={field} path={path} kind="number" locked={locked} showError={showError || (wrong !== null && typing === null)} onBlur={() => setTyping(null)} message={(value ?? null) === null ? undefined : HOW_EURO}>
      <input
        id={`field-${path.replace(/\./g, '__')}`}
        name={path}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        placeholder="e.g. 12,500.50"
        disabled={locked}
        value={text}
        onChange={(e) => change(e.target.value)}
      />
    </Box>
  )
})

export const EuroCell = ({ cellData }: DefaultCellComponentProps) => <span>{shown(cellData)}</span>

// The versions screen. Digits, commas and full stops only, so there is nothing to escape.
export const EuroDiff = ({ comparisonValue, field, locale, nestingLevel, versionValue }: FieldDiffClientProps) => {
  const { i18n } = useTranslation()
  const { From, To } = getHTMLDiffComponents({ fromHTML: `<p>${shown(comparisonValue)}</p>`, toHTML: `<p>${shown(versionValue)}</p>`, tokenizeByCharacter: false })
  return <FieldDiffContainer From={From} To={To} i18n={i18n} label={{ label: 'label' in field ? field.label : undefined, locale }} nestingLevel={nestingLevel} />
}
