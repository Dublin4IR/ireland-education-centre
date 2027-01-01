'use client'

import { ConfirmationModal, useModal, useTranslation } from '@payloadcms/ui'
import { usePathname } from 'next/navigation'
import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react'

const ASK = 'leave-by-back'
type Entries = EventTarget & { currentEntry: { index: number } | null }
const entries = () => (window as { navigation?: Entries }).navigation
// Payload's own answer to "would something be lost?": its form, and our reply box, stop this event when there is unsaved text.
const unsaved = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

// Around the whole admin panel, for the browser's Back and Forward.
// 1. Payload asks about unsaved text only when a link is clicked or the page is loaded again. Back and Forward change the screen
// without either, and the text was gone. So they are undone first, and go on only when the person says so.
// 2. When a list is opened by its address, Payload writes the filters into it with an empty history entry (ListQuery), and Next
// does nothing when Back comes to such an entry: the address changed and the old screen stayed. Then the page is loaded again.
// A link inside one page keeps its path.
export const BackAgain = ({ children }: { children?: ReactNode }) => {
  const shown = usePathname()
  const { t } = useTranslation()
  const { closeModal, openModal } = useModal()
  const steps = useRef(0) // from where the person wanted to go back to the page with the text
  const leaving = useRef(false)
  const undoing = useRef(false)
  const at = useRef<number>(undefined) // the place of this page in the history
  const moved = useEffectEvent(() => {
    if (window.location.pathname === shown) at.current = entries()?.currentEntry?.index
  })
  const back = useEffectEvent((event: PopStateEvent) => {
    if (window.location.pathname === shown) {
      // The address is back where it was. Next never heard that it had changed.
      if (undoing.current) event.stopImmediatePropagation()
      undoing.current = false
      return
    }
    if (!leaving.current && unsaved()) {
      event.stopImmediatePropagation()
      const now = entries()?.currentEntry?.index
      // ponytail: a browser older than 2026 may not say which way it went. Then it was Back, as nearly always.
      steps.current = at.current === undefined || now === undefined ? 1 : at.current - now
      undoing.current = true
      window.history.go(steps.current)
      openModal(ASK)
    } else if (!event.state) window.location.reload()
  })
  useEffect(() => {
    leaving.current = false
    undoing.current = false
    moved()
  }, [shown])
  // Once, and never again: a window calls its listeners in the order they came, and this one has to be before Next's.
  useEffect(() => {
    const onMove = () => moved()
    const onBack = (event: PopStateEvent) => back(event)
    // The person has said "leave": a page that is loaded again does not ask a second time.
    const onUnload = (event: Event) => leaving.current && event.stopImmediatePropagation()
    entries()?.addEventListener('currententrychange', onMove)
    window.addEventListener('popstate', onBack)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      entries()?.removeEventListener('currententrychange', onMove)
      window.removeEventListener('popstate', onBack)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [])
  return (
    <>
      {children}
      <ConfirmationModal
        body={t('general:changesNotSaved')}
        cancelLabel={t('general:stayOnThisPage')}
        confirmLabel={t('general:leaveAnyway')}
        heading={t('general:leaveWithoutSaving')}
        modalSlug={ASK}
        onConfirm={() => {
          closeModal(ASK)
          leaving.current = true
          window.history.go(-steps.current)
        }}
      />
    </>
  )
}
