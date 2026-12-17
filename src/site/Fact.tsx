import { isOverdue, safeHref, day } from './rules'
import { text } from './text'

// The source and checked date every fact shows (T1-07), and the "being rechecked" note once it is overdue (D-112).
export function Fact({ meta, now }: { meta: { sourceUrl?: string | null; checkedOn?: string | null; reviewDue?: string | null }; now?: Date }) {
  const href = safeHref(meta.sourceUrl)
  return (
    <span>
      {href ? (
        <a href={href} rel="noopener noreferrer">
          {text.source}: {new URL(href).hostname}
        </a>
      ) : null}{' '}
      {meta.checkedOn ? <>{text.checkedOn} <time dateTime={day(meta.checkedOn)}>{day(meta.checkedOn)}</time>. </> : null}
      {isOverdue(meta.reviewDue, now) ? <em>{text.beingRechecked}</em> : null}
    </span>
  )
}
