'use client'

import { useEffect } from 'react'

// A browser may bring a whole page back from memory on "Back", even after signing out. Ask the server again then.
export const Fresh = () => {
  useEffect(() => {
    const shown = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload()
    }
    window.addEventListener('pageshow', shown)
    return () => window.removeEventListener('pageshow', shown)
  }, [])
  return null
}

// Takes ?done= out of the address once its sentence is shown, so that a reload or "Back" does not say it again. After
// the first effects: Next's router starts to follow `history` in one of them.
export const Said = () => {
  useEffect(() => {
    const timer = setTimeout(() => {
      const url = new URL(window.location.href)
      url.searchParams.delete('done')
      window.history.replaceState(null, '', url)
    })
    return () => clearTimeout(timer)
  }, [])
  return null
}
