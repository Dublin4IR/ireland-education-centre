'use client'
import { text } from './text'

export function ErrorView({ retry }: { retry?: () => void }) {
  return (
    <>
      <h1>{text.error.title}</h1>
      <p>{text.error.body}</p>
      {retry ? (
        <button type="button" onClick={retry}>
          {text.error.retry}
        </button>
      ) : null}
      <p>
        <a href="/">{text.back}</a>
      </p>
    </>
  )
}
