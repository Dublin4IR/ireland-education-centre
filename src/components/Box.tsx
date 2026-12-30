'use client'

import { FieldDescription, FieldError, FieldLabel } from '@payloadcms/ui'
import type { ReactNode } from 'react'
import type { StaticDescription, StaticLabel } from 'payload'

// A text the box cannot read stays in the form as this. No date and no number can be read from it, so the server refuses it
// too, also in a draft, where Payload skips the checks and would read "12,50" as 12.
export type Refused = { typed: string }
export const refusedText = (value: unknown): string | null => (value && typeof value === 'object' && 'typed' in value ? String(value.typed) : null)

type Field = { admin?: { className?: string; description?: StaticDescription }; label?: StaticLabel | false; required?: boolean }
type Props = { field: Field; path: string; kind: string; locked: boolean; showError: boolean; message?: string; onBlur: () => void; children: ReactNode }

// The frame Payload gives its own boxes: label, reason, box, help text.
export const Box = ({ field, path, kind, locked, showError, message, onBlur, children }: Props) => (
  <div onBlur={onBlur} className={['field-type', kind, field.admin?.className, showError && `error ${kind}--has-error`, locked && 'read-only'].filter(Boolean).join(' ')}>
    <FieldLabel label={field.label || undefined} path={path} required={field.required} />
    <div className="field-type__wrap" id={kind === 'date-time-field' ? `field-${path.replace(/\./g, '__')}` : undefined}>
      <FieldError path={path} showError={showError} message={message} />
      {children}
    </div>
    <FieldDescription description={field.admin?.description} path={path} />
  </div>
)
