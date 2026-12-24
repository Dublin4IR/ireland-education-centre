// Server errors go to Sentry when SENTRY_DSN is set: from the server only, so no script and no cookie in the browser.
// Only what is listed here leaves: the kind of error, its code, the places in the code, and the page pattern or the job.
// An error's own text can quote what a person typed, an address or a file name, so it stays in the Vercel logs. These
// texts name code, or a connection, and nothing else.
const SAFE =
  /^(Cannot (read|set) properties of (undefined|null) \((reading|setting) '[\w$]+'\)|(\(intermediate value\))?[\w$.()]* is not (a function|defined|a constructor)|fetch failed|timeout exceeded when trying to connect|Connection terminated( unexpectedly| due to connection timeout)?)$/
const HIDDEN = 'Text kept out: see the Vercel logs at this time'
const HOUR = 60 * 60 * 1000

const word = (value: unknown): string => (/^[\w$.-]{1,80}$/.test(String(value ?? '')) ? String(value) : '')

// Our own code shows as built (.next/server/chunks/_1act3.js:10:82542): `node scripts/place.ts` finds the line it came from.
// A stack starts with the error's own text, which can hold lines a visitor made up, so only what follows it is read. When the
// text was changed later, nothing tells the two apart: then no place. (A text that was only shortened would pass: no code does that.)
const framesOf = (stack = '', message = '') => {
  const start = stack.indexOf(message)
  if (start < 0) return []
  return stack.slice(start + message.length).split('\n').flatMap((line) => {
    const [, name, filename, lineno, colno] = /^\s+at (?:(?:async )?(.*?) \()?.*?\/((?:\.next\/server|node_modules|src|test)\/.*?):(\d+):(\d+)\)?$/.exec(line) ?? []
    if (!filename) return [] // Node's own code
    return [{ filename, function: /^[\w$.<> [\]]{1,80}$/.exec(name)?.[0], lineno: Number(lineno), colno: Number(colno), in_app: !filename.startsWith('node_modules') }]
  })
}

// One report an hour for the same error from one server, so that a fault everybody meets, or somebody repeats on purpose,
// does not use up the month's 5,000. Sentry's own count is therefore lower than the real one.
// ponytail: each server counts for itself; a shared table if many servers run at once.
const last = new Map<string, number>()
const MAX_AN_HOUR = 60 // different errors, so also the most `last` ever holds

// The sending, for the caller to run once the answer is out, or null when there is nothing to send. Neither throws.
export const report = (error: unknown, { where = '', text = '', digest }: { where?: string; text?: string; digest?: unknown } = {}): (() => Promise<void>) | null => {
  const dsn = process.env.SENTRY_DSN
  if (!dsn) return null
  const { name, message, stack, status, code, cause } = (error instanceof Error ? error : { name: 'NotAnError' }) as Error & { status?: number; code?: unknown }
  if (status && status >= 400 && status < 500) return null // the caller's mistake, such as a wrong password
  const from = (cause ?? {}) as { code?: unknown; message?: string; table?: unknown; constraint?: unknown }
  const type = word(name) || 'Error'
  const codes = [code, from.code, from.table, from.constraint].map(word).filter(Boolean).join(' ')
  const value = [text || [message, from.message].find((m) => m && SAFE.test(m)) || HIDDEN, codes && `(${codes})`].filter(Boolean).join(' ')
  const frames = framesOf(stack, message)
  const at = frames.find((f) => f.in_app) ?? frames[0]
  // The page counts only when the place is not known: a database that is down is one issue, not one for each page. A job
  // always counts, because Payload wraps what a job throws and every job then fails at the same place.
  const fingerprint = [type, value, at ? `${at.filename}:${at.lineno}:${at.colno}` : where, where.startsWith('job ') ? where : '']

  const now = Date.now()
  for (const [old, sent] of last) if (now - sent >= HOUR) last.delete(old)
  const key = fingerprint.join()
  if (last.has(key) || last.size >= MAX_AN_HOUR) return null
  last.set(key, now)

  const event = {
    event_id: crypto.randomUUID().replaceAll('-', ''),
    timestamp: now / 1000,
    platform: 'node',
    level: 'error',
    environment: process.env.VERCEL_ENV ?? 'local',
    release: process.env.VERCEL_GIT_COMMIT_SHA,
    transaction: where || undefined,
    tags: { digest: word(digest) || undefined }, // the number Next writes beside the same error in the logs
    fingerprint, // what Sentry counts as one issue
    exception: { values: [{ type, value, stacktrace: frames.length ? { frames: frames.reverse() } : undefined }] }, // Sentry wants the oldest first
  }
  return async () => {
    try {
      const { origin, pathname } = new URL(dsn)
      const res = await fetch(`${origin}/api${pathname}/envelope/`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-sentry-envelope' },
        body: [{ event_id: event.event_id, dsn, sent_at: new Date().toISOString() }, { type: 'event' }, event].map((part) => JSON.stringify(part)).join('\n'),
        signal: AbortSignal.timeout(5000),
      })
      if (!res.ok) console.error(`error report: Sentry answered ${res.status}`)
    } catch (err) {
      console.error(`error report: not sent (${(err as Error).name})`) // not the logger, which would report this too
    }
  }
}
