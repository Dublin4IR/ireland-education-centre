'use client'

import { text } from './_lib/text'

// Says nothing about the cause: that is in the server log.
export default function AccountError({ retry }: { retry: () => void }) {
  return (
    <>
      <title>{text.error.title}</title>
      <h1>{text.error.title}</h1>
      <p role="alert">{text.error.line}</p>
      <button type="button" onClick={() => retry()}>
        {text.error.again}
      </button>
    </>
  )
}
