import { defaultLoggerOptions, type Config } from 'payload'

// A failed query carries its values in the error, and Payload logs the whole error: for a staff row that is the
// password hash and the 2-step secret, for others names and emails. Keep the query and the reason, drop the values.
const clean = (value: unknown): unknown => {
  if (!(value instanceof Error)) return value
  const error = value as Error & { params?: unknown; detail?: unknown; where?: unknown }
  const at = error.message.indexOf('\nparams:')
  if ('params' in error && at >= 0) {
    const short = error.message.slice(0, at)
    error.stack = error.stack?.replace(error.message, () => short)
    error.message = short
    error.params = undefined
  }
  if (error.cause) {
    // Postgres repeats values too: "Key (email)=(...) already exists", "invalid input syntax for type uuid: ...".
    // P0001 is our own trigger text, which holds none.
    const { code, message } = error.cause as { code?: string; message?: string }
    error.cause = code ? `Postgres error ${code}${code === 'P0001' ? `: ${message}` : ''}` : clean(error.cause)
  }
  return error
}

export const logger = {
  destination: defaultLoggerOptions,
  options: {
    hooks: {
      logMethod(args, method) {
        const [first, ...rest] = args as unknown[]
        const safe = first && typeof first === 'object' && 'err' in first ? { ...first, err: clean(first.err) } : clean(first)
        method.apply(this, [safe, ...rest] as unknown as Parameters<typeof method>)
      },
    },
  },
} satisfies Config['logger']
