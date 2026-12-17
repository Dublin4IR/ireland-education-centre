import { after } from 'next/server'
import type { Payload } from 'payload'

// For emails: a failure is logged and never undoes or fails what has already been saved.
// Logs the kind of error only: the full one can carry tokens and personal data.
export const quietly = async (payload: Payload, work: () => Promise<unknown>): Promise<void> => {
  try {
    await work()
  } catch (err) {
    payload.logger.error({ msg: 'work after the answer failed', kind: err instanceof Error ? err.name : 'unknown' })
  }
}

// Runs once the answer has gone out, so neither its time nor its result says whether an account exists.
export const later = (payload: Payload, work: () => Promise<unknown>) => after(() => quietly(payload, work))
