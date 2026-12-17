'use client'

import { SelectInput, useField } from '@payloadcms/ui'

type Props = { path: string; options: { label: string; value: string }[]; readOnly: boolean }

export const StatusSelect = ({ path, options, readOnly }: Props) => {
  const { value, setValue, showError, errorMessage, disabled } = useField<string>({ path })
  return (
    <SelectInput
      name={path}
      path={path}
      label="Status"
      options={options}
      value={value}
      isClearable={false}
      readOnly={readOnly || disabled}
      showError={showError}
      description={
        showError ? errorMessage : readOnly ? 'Cannot be changed: not sent by the student yet, or the student deleted their account.' : 'The student gets an email that something changed.'
      }
      onChange={(option) => setValue((option as { value?: string } | null)?.value)}
    />
  )
}
