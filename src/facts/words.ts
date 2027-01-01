// Apart from college.ts, so that the browser can read it too.

// "sent_to_iec" is "Sent to IEC" on a staff screen.
export const readable = (raw: string) => {
  const words = raw.replaceAll('_', ' ').replace(/\b(iec|sim)\b/gi, (name) => name.toUpperCase())
  return words.charAt(0).toUpperCase() + words.slice(1)
}

export const NO_NAME = 'No name: a script, or an older save.'

export const OTHER_COLLEGE = 'This campus belongs to another college than the course.'
