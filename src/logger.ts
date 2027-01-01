import { after } from 'next/server'
import { defaultLoggerOptions, type Config } from 'payload'
import { report } from './errorReport'

// An error of the AWS client (it puts `$metadata` on all of them, a refused connection too) carries the bucket, the address
// and the whole answer. Keep what kind it was and where in the code.
const storageError = (error: Error) => {
  const { name, code, $metadata } = error as Error & { code?: unknown; $metadata?: { httpStatusCode?: number } }
  const kind = [name, code, $metadata?.httpStatusCode].filter(Boolean).join(' ')
  const short = new Error(`Storage failed: ${kind}`)
  short.stack = [`${short}`, ...(error.stack?.split('\n').filter((line) => /^\s+at /.test(line)) ?? [])].join('\n')
  return short
}

// A refusal (an answer of 400 to 499) may name companies in quotation marks. A name may hold marks itself, so all from the
// first to the last goes. A copy: the original's words are what the person reads.
const unnamed = (error: Error): Error => {
  const { status = 0, message, stack } = error as Error & { status?: number }
  if (status < 400 || status >= 500) return error
  const short = message.replace(/"[\s\S]*"/, '"..."')
  if (short === message) return error
  return Object.assign(Object.create(Object.getPrototypeOf(error)), error, { message: short, stack: stack?.replace(message, () => short) })
}

// A failed query carries its values in the error, and Payload logs the whole error: for a staff row that is the
// password hash and the 2-step secret, for others names and emails. Keep the query and the reason, drop the values.
const clean = (value: unknown): unknown => {
  if (!(value instanceof Error)) return value
  if ('$metadata' in value) return storageError(value)
  // Payload copies the text of what a job throws, values too, and puts the whole job in `args`, earlier tries too. Not changed
  // but copied, because Payload reads `args` again after this.
  const error = ('args' in value ? Object.assign(new Error(value.message), { stack: value.stack }) : unnamed(value)) as Error & { params?: unknown; detail?: unknown; where?: unknown }
  const at = error.message.indexOf('\nparams:')
  if (at >= 0) {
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

// Every error line also goes to Sentry (src/errorReport.ts), once the answer is out. `msg` goes along only beside `kind`: those
// lines are our own, with fixed words. Others get their place in the code only, as Payload's can hold file names.
const tellSentry = (first: unknown): void => {
  let send: ReturnType<typeof report> = null
  try {
    const { err, msg, kind, job, taskSlug } = (first && typeof first === 'object' ? first : {}) as Record<string, unknown>
    const line = Object.assign(new Error(), { name: 'LogLine' })
    Error.captureStackTrace(line, logger.options.hooks.logMethod) // the place that logs, not this one: once built, both are in one file
    const task = taskSlug ?? job
    send = report(first instanceof Error ? first : (err ?? line), {
      where: typeof task === 'string' ? `job ${task}` : '',
      text: !err && typeof msg === 'string' && typeof kind === 'string' ? `${msg}: ${kind}` : '',
    })
    if (send) after(send)
  } catch {
    void send?.() // outside a request, where nothing waits for it
  }
}

export const logger = {
  destination: defaultLoggerOptions,
  options: {
    hooks: {
      logMethod(args, method, level) {
        const [first, ...rest] = args as unknown[]
        if (level >= 50) tellSentry(first)
        const { err, job } = (first && typeof first === 'object' ? first : {}) as { err?: unknown; job?: { id?: unknown } | null }
        const safe = err === undefined ? clean(first) : { ...(first as object), err: clean(err), ...(job && typeof job === 'object' && { job: job.id }) }
        method.apply(this, [safe, ...rest] as unknown as Parameters<typeof method>)
      },
    },
  },
} satisfies Config['logger']
