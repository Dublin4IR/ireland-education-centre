import { APIError } from 'payload'

export const changed = () => new APIError('This was changed since you opened it, by a colleague or by your own last save. Nothing was saved. Copy your text, reload this page, then put your text in again.', 409, undefined, true)
export const iso = (at: string | null | undefined) => (at ? new Date(at).toISOString() : undefined)
