// Consultation times and links with no database or framework in them (T1-30, D-196).

export const SLOT_MINUTES = 30
const MINUTE = 60_000

const dublin = new Intl.DateTimeFormat('sv-SE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Dublin' }) // "2027-03-28 10:00"

// The moment at which clocks in Dublin show this day and time. Dublin is at UTC or one hour ahead, so both are tried.
// Null when no clock shows it (the hour skipped in March), when two moments do (the hour repeated in October), or
// when it is not a real day and time.
export const dublinInstant = (day: unknown, time: unknown): Date | null => {
  if (typeof day !== 'string' || typeof time !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || !/^\d\d:\d\d$/.test(time)) return null
  const asUtc = Date.parse(`${day}T${time}:00Z`)
  if (isNaN(asUtc)) return null
  const found = [0, 60].map((ahead) => new Date(asUtc - ahead * MINUTE)).filter((moment) => dublin.format(moment) === `${day} ${time}`)
  return found.length === 1 ? found[0] : null
}

// How many whole slots fit in a block, counted in real minutes, so a block across a clock change is an hour longer or
// shorter than it looks. Minutes left over make no slot.
export const readBlock = (block: { date?: unknown; start?: unknown; end?: unknown }, now = new Date()): { first: Date; count: number } | { error: string } => {
  const [first, end] = [dublinInstant(block.date, block.start), dublinInstant(block.date, block.end)]
  if (!first || !end) return { error: 'Choose a real date, start and end. On the two nights the clocks change, avoid times between 01:00 and 02:00.' }
  if (first <= now) return { error: 'The block must start in the future.' }
  const count = Math.floor((end.getTime() - first.getTime()) / (SLOT_MINUTES * MINUTE))
  return count < 1 ? { error: `The end must be at least ${SLOT_MINUTES} minutes after the start.` } : { first, count }
}

// A Google Meet room only: ten letters, as Google's own help says. `/new`, `/landing` and a nickname give no fixed room. The address is taken apart, not searched, so "https://meet.google.com@evil.example" does not pass.
// What follows ? or # is dropped: Meet has a page that forwards to any address given there.
export const cleanMeetLink = (link: unknown): string | null => {
  if (typeof link !== 'string' || !URL.canParse(link.trim())) return null
  const { origin, username, password, pathname } = new URL(link.trim())
  return origin === 'https://meet.google.com' && !username && !password && /^\/[a-z]{3}-?[a-z]{4}-?[a-z]{3}$/i.test(pathname) ? origin + pathname : null
}

// Which room a clean link opens. Google lets people leave out the hyphens of a code, and capitals are taken as the same,
// to be safe. `refuseUsedLink` in slots.ts does the same in SQL.
export const meetRoom = (link: string): string => link.toLowerCase().replaceAll('-', '')

// "Thursday 28 January 2027 at 10:00 Greenwich Mean Time". The zone in words, so it is right in summer and winter.
const when = new Intl.DateTimeFormat('en-IE', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Dublin', timeZoneName: 'long',
})
export const irishTime = (moment: Date | string): string => `${when.format(new Date(moment))} (the time in Dublin)`
