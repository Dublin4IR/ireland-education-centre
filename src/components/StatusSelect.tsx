'use client'

import { SelectInput, useField, useFormFields } from '@payloadcms/ui'

type Props = { path: string; options: { label: string; value: string; closing: boolean }[]; readOnly: boolean }

const ASK = 'This closes the application. Only an Admin can open it again. Close it?'

export const StatusSelect = ({ path, options, readOnly }: Props) => {
  const { value, initialValue, setValue, showError, errorMessage, disabled } = useField<string>({ path })
  // From the form, not from the server's first draw: a save changes it, and the page stays.
  const closed = useFormFields(([fields]) => Boolean(fields?.closedAt?.value))
  const closes = (key?: string) => options.some((o) => o.closing && o.value === key)
  const choose = (key?: string) => {
    const agreed = value !== initialValue && closes(value) // to another closing status, not saved yet
    if (key !== value && closes(key) && !closed && !agreed && !window.confirm(ASK)) return // the box goes on showing `value`
    setValue(key)
  }
  return (
    <SelectInput
      name={path}
      path={path}
      label="Status"
      options={options.map(({ label, value, closing }) => ({ label: closing ? `${label} (closes the application)` : label, value }))}
      value={value}
      isClearable={false}
      readOnly={readOnly || disabled}
      showError={showError}
      description={
        showError ? errorMessage : readOnly ? 'Cannot be changed: not sent by the student yet, or the student deleted their account.' : 'The student gets an email that something changed.'
      }
      onChange={(option) => choose((option as { value?: string } | null)?.value)}
    />
  )
}
