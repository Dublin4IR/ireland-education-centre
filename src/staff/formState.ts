import type { ServerFunctionClientArgs } from 'payload'

// Payload's window "Document modified" covers the page and offers only "Reload". On a staff page it also came when the colleague
// had just signed in, and what the Admin had typed was lost. A real change is refused when saving (`judgeStaff`).
export const withoutFalseAlarm = ({ name, args }: ServerFunctionClientArgs): ServerFunctionClientArgs => ({
  name,
  args: name === 'form-state' && args.collectionSlug === 'users' ? { ...args, checkForStaleData: false } : args,
})

const chosen = (path: string, select: unknown): boolean => {
  if (select === true) return true
  const [first, ...rest] = path.split('.')
  const inner = (select as Record<string, unknown> | null)?.[first]
  return inner !== undefined && (inner === true || (rest.length > 0 && chosen(rest.join('.'), inner)))
}

// "Edit many", the only form that asks with `select`, keeps the value of a box that was taken away again and saves it. Each
// change of the choice asks here for the form, so the answer empties what is not chosen and takes it out of what is sent.
export const onlyChosen = ({ name, args }: ServerFunctionClientArgs, answer: unknown): unknown => {
  const { formState, select } = args as { formState?: object; select?: unknown }
  const { state } = (answer ?? {}) as { state?: Record<string, unknown> }
  if (name !== 'form-state' || !select || !formState || !state) return answer
  const gone = Object.keys(formState).filter((path) => !chosen(path, select))
  return { ...(answer as object), state: { ...state, ...Object.fromEntries(gone.map((path) => [path, { disableFormData: true, valid: true, value: undefined, initialValue: undefined }])) } }
}
