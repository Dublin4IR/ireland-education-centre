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
