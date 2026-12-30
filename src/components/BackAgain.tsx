'use client'

import { usePathname } from 'next/navigation'
import { useEffect, type ReactNode } from 'react'

// Around the whole admin panel. When a list is opened by its address, Payload writes the filters into it with an empty history
// entry (ListQuery), and Next does nothing when Back comes to such an entry: the address changed and the old screen stayed.
// Then the page is loaded again. Unsaved text is asked about first, as always. A link inside one page keeps its path.
export const BackAgain = ({ children }: { children?: ReactNode }) => {
  const shown = usePathname()
  useEffect(() => {
    const back = (event: PopStateEvent) => {
      if (!event.state && window.location.pathname !== shown) window.location.reload()
    }
    window.addEventListener('popstate', back)
    return () => window.removeEventListener('popstate', back)
  }, [shown])
  return children
}
