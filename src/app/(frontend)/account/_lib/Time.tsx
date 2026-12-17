'use client'

import { useSyncExternalStore } from 'react'
import { text } from './text'

// Times in the zone of the student's device (T1-30). The server does not know it: it writes Irish time, and the browser
// changes it right after loading. Both say which zone they mean.
const IRISH = 'Europe/Dublin'
const never = () => () => undefined
const deviceZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || IRISH
export const useZone = () => useSyncExternalStore(never, deviceZone, () => IRISH)

// "Thu, 28 Jan 2027, 16:00 GMT+6". The offset, because short names mean different zones in different countries (IST).
export const timeIn = (zone: string, at: string) =>
  new Intl.DateTimeFormat('en-IE', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone, timeZoneName: 'shortOffset',
  }).format(new Date(at))
export const dayIn = (zone: string, at: string) =>
  new Intl.DateTimeFormat('en-IE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: zone }).format(new Date(at))

export const Time = ({ at }: { at: string }) => <time dateTime={at}>{timeIn(useZone(), at)}</time>
export const ZoneNote = () => <p>{text.zone(useZone().replaceAll('_', ' '))}</p>
