import type { ReactNode } from 'react'
import { isSlug, safeHref } from './rules'

// Draws the editor's rich text (Lexical JSON) with React elements only: no raw HTML anywhere. The editor accepts a
// small set of nodes (facts/editor.ts); anything else is drawn as its children, or not at all.
type Node = {
  type?: string
  text?: string
  format?: number | string
  tag?: string
  listType?: string
  children?: Node[]
  fields?: { url?: string; linkType?: string; doc?: { relationTo?: string; value?: unknown } }
}

// https, mailto:, tel:, a page of this site or a #anchor. A stored "javascript:" link is dropped even though the editor refuses it.
export const linkTarget = (node: Node): string | undefined => {
  const { url, linkType, doc } = node.fields ?? {}
  if (linkType === 'internal') {
    const v = doc?.value as { slug?: unknown } | string | undefined
    if (!v || typeof v !== 'object' || !isSlug(v.slug)) return undefined
    return doc?.relationTo === 'pages' ? `/pages/${v.slug}` : doc?.relationTo === 'guide-pages' ? `/guide#${v.slug}` : undefined
  }
  if (!url) return undefined
  if (url.startsWith('https://')) return safeHref(url)
  if (/^mailto:[^\s\\]+$/.test(url) || /^tel:\+?[\d-]+$/.test(url)) return url
  if (/^\/(?![/\\])[^\s\\]*$/.test(url) || /^#[\w-]+$/.test(url)) return url
  return undefined
}

const kids = (nodes: unknown): ReactNode => (Array.isArray(nodes) ? nodes.map((n, i) => (n && typeof n === 'object' ? <Item key={i} node={n as Node} /> : null)) : null)

const Item = ({ node }: { node: Node }): ReactNode => {
  switch (node.type) {
    case 'text': {
      const f = typeof node.format === 'number' ? node.format : 0
      let out: ReactNode = node.text ?? ''
      if (f & 1) out = <strong>{out}</strong>
      if (f & 2) out = <em>{out}</em>
      return out
    }
    case 'linebreak':
      return <br />
    case 'paragraph':
      return <p>{kids(node.children)}</p>
    case 'heading': {
      const H = node.tag === 'h3' ? 'h3' : node.tag === 'h4' ? 'h4' : 'h2' // h1 is the page title
      return <H>{kids(node.children)}</H>
    }
    case 'list': {
      const L = node.listType === 'number' ? 'ol' : 'ul'
      return <L>{kids(node.children)}</L>
    }
    case 'listitem':
      return <li>{kids(node.children)}</li>
    case 'link':
    case 'autolink': {
      const href = linkTarget(node)
      return href ? <a href={href}>{kids(node.children)}</a> : <>{kids(node.children)}</>
    }
    default:
      return <>{kids(node.children)}</>
  }
}

export const RichText = ({ body }: { body: unknown }) => {
  const root = body && typeof body === 'object' ? (body as { root?: Node }).root : undefined
  return <div>{kids(root?.children)}</div>
}
