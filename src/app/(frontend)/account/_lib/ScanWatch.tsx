'use client'

import { useRouter } from 'next/navigation'
import { useEffect, useState } from 'react'
import { forStudent } from './Form'
import { text } from './text'

export type Watched = { id: string; name: string; state: 'pending' | 'clean' | 'infected' | 'rejected' }

const SECOND = 1000
const MINUTE = 60 * SECOND
const t = text.documents
const waits = (files: Watched[]) => files.filter((f) => f.state === 'pending').map((f) => f.id)

// While a file waits for its virus check, asks our API which ones still do, and reads the page again only when that
// changed: reading it again when the login has ended would leave the page, and what was chosen in the form would be lost.
// `lateIn`: how long until a file has waited an hour, when the page has other words for it.
export const ScanWatch = ({ files, lateIn }: { files: Watched[]; lateIn?: number }) => {
  const router = useRouter()
  // Said once, when the page that was read again brings a result.
  const [last, setLast] = useState(files)
  const [said, setSaid] = useState('')
  if (last !== files) {
    const before = waits(last)
    const done = files.flatMap((f) => (f.state !== 'pending' && before.includes(f.id) ? [`${f.name}: ${f.state === 'clean' ? t.ready : t[f.state]}`] : []))
    setLast(files)
    if (done.length) setSaid(done.join(' '))
    else if (waits(files).some((id) => !before.includes(id))) setSaid('') // a new file: the old result is no news
  }

  const waiting = waits(files).join()
  useEffect(() => {
    if (!waiting) return
    const from = Date.now()
    let asked = from
    let busy = false
    let signedOut = false
    const ask = async () => {
      busy = true
      const res = await fetch('/api/student-documents/waiting', { headers: forStudent(), signal: AbortSignal.timeout(10 * SECOND) }).catch(() => null)
      const now = res?.ok ? ((await res.json().catch(() => null)) as { waiting: string[] } | null)?.waiting : undefined
      busy = false
      if (res?.status === 403) return clearInterval(timer) // somebody else by now
      signedOut = res?.status === 401 // may sign in again in another tab
      if (now && (waiting.split(',').some((id) => !now.includes(id)) || (lateIn !== undefined && Date.now() - from >= lateIn))) router.refresh()
    }
    const timer = setInterval(() => {
      const now = Date.now()
      if (document.hidden || busy || now - asked < (!signedOut && now - from <= 10 * MINUTE ? 15 * SECOND : MINUTE)) return
      asked = now
      void ask()
    }, SECOND)
    return () => clearInterval(timer)
  }, [waiting, lateIn, router])

  return (
    <p role="status" style={{ overflowWrap: 'anywhere' }}>
      {said}
    </p>
  )
}
