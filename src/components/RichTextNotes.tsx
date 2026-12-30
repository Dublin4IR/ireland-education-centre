'use client'

import { useField } from '@payloadcms/ui'

// For every rich text box (src/facts/editor.ts).
export const PasteHint = () => <p className="field-description">Tables and pictures cannot be pasted here. A link to another site must start with https://.</p>

// In place of Payload's own error, which is one line that is cut at its end, and hidden on a phone: too small for the names of links.
export const BodyError = ({ path }: { path: string }) => {
  const { errorMessage, showError } = useField({ path })
  if (!showError) return null
  return (
    <p role="alert" style={{ color: 'var(--theme-error-600)', margin: '0 0 0.5rem', overflowWrap: 'anywhere' }}>
      {errorMessage}
    </p>
  )
}
