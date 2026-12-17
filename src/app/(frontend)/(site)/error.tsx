'use client'
import { ErrorView } from '../../../site/ErrorView'

// The page's own error is logged by Next; the visitor sees a plain message, never the error.
// `retry` asks the server again; Next's `reset` only redraws what failed, so it would fail the same way.
export default function Error({ retry }: { error: Error; retry: () => void }) {
  return <ErrorView retry={retry} />
}
