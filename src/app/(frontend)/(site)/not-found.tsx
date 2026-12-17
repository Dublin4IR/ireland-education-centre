import type { Metadata } from 'next'
import { NotFoundView } from '../../../site/views'
import { text } from '../../../site/text'

export const metadata: Metadata = { title: text.notFound.title }

// Next 16.4 sends the page of a missing row as an empty shell, and the browser draws this page and drops the head,
// so the metadata above reaches only visitors without JavaScript; with it, React puts the <title> below into the head.
export default function NotFound() {
  return (
    <>
      <title>{`${text.notFound.title} | ${text.siteName}`}</title>
      <NotFoundView />
    </>
  )
}
