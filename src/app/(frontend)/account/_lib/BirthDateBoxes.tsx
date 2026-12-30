'use client'

import { useId } from 'react'
import { text } from './text'

// A date of birth in three boxes. The browser's own date box shows day and month in the order of its language, so 3 April
// became 4 March for some. Used at sign-up and where an Admin corrects the date (src/components/CorrectBirthDate.tsx).
const f = text.fields
const MONTHS = Array.from({ length: 12 }, (_, m) => new Intl.DateTimeFormat('en-GB', { month: 'long', timeZone: 'UTC' }).format(Date.UTC(2000, m)))

// "2000-04-03" from the boxes. Anything that is no such day stays no day, and `birthDateError` refuses it.
export const typedDay = (get: (name: string) => unknown): string => {
  const [year, month, day] = ['birthYear', 'birthMonth', 'birthDay'].map((name) => String(get(name) ?? '').trim())
  return `${year}-${month}-${day.padStart(2, '0')}`
}

type Props = { error?: string; hint?: string; signUp?: boolean } // signUp: needed, and the browser may fill it in

export const BirthDateBoxes = ({ error, hint, signUp }: Props) => {
  const id = useId()
  const box = (name: 'birthDay' | 'birthMonth' | 'birthYear', token: string) => ({
    id: `${id}${name}`, name, required: signUp, autoComplete: signUp ? token : 'off', 'aria-invalid': error ? true : undefined, 'aria-describedby': error && `${id}e`,
  })
  const label = (name: 'birthDay' | 'birthMonth' | 'birthYear') => <label htmlFor={`${id}${name}`}>{f[name]}</label>
  const size = (width: string) => ({ display: 'block', width, boxSizing: 'border-box' }) as const
  // The name is for `Form`: it then knows that an error about `dateOfBirth` has its place here.
  return (
    <fieldset name="dateOfBirth" aria-label={signUp ? undefined : f.correctBirthDate} aria-describedby={hint && `${id}h`} style={{ margin: '1em 0', padding: 0, border: 0, minWidth: 0 }}>
      <legend style={{ padding: 0 }}>{signUp ? f.dateOfBirth : f.correctDate}</legend>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75em' }}>
        <div>
          {label('birthDay')}
          <input {...box('birthDay', 'bday-day')} type="text" inputMode="numeric" style={size('4em')} />
        </div>
        <div>
          {label('birthMonth')}
          <select {...box('birthMonth', 'bday-month')} defaultValue="" style={size('9em')}>
            <option value="">{f.choose}</option>
            {MONTHS.map((month, m) => (
              <option key={month} value={String(m + 1).padStart(2, '0')}>
                {month}
              </option>
            ))}
          </select>
        </div>
        <div>
          {label('birthYear')}
          <input {...box('birthYear', 'bday-year')} type="text" inputMode="numeric" style={size('5em')} />
        </div>
      </div>
      {hint ? <div id={`${id}h`}>{hint}</div> : null}
      {error ? <div id={`${id}e`}>{error}</div> : null}
    </fieldset>
  )
}
