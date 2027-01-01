import {
  BoldFeature,
  FixedToolbarFeature,
  HeadingFeature,
  ItalicFeature,
  lexicalEditor,
  LinkFeature,
  OrderedListFeature,
  ParagraphFeature,
  UnorderedListFeature,
} from '@payloadcms/richtext-lexical'
import { ValidationError, type Field, type FieldHook, type RichTextFieldValidation, type TextFieldSingleValidation } from 'payload'
import { richText } from 'payload/shared'

// Payload's own check accepts any address, "javascript:" included, and leaves the cleaning to whoever renders it.
const goodUrl = (value: unknown) => typeof value === 'string' && /^(https:\/\/[^\s\\]+|mailto:[^\s\\]+|tel:\+?[\d-]+|\/(?![/\\])[^\s\\]*|#[\w-]+)$/.test(value)
const ALLOWED = 'Use an https:// address, mailto:, tel: or a page on this site starting with /.'
const linkUrl: TextFieldSingleValidation = (value, { siblingData }) => (siblingData as { linkType?: string }).linkType === 'internal' || goodUrl(value) || ALLOWED

type Node = { type?: unknown; text?: unknown; children?: unknown; fields?: { linkType?: unknown; url?: unknown; doc?: { value?: unknown } | null } | null }
const kids = (node: Node) => (Array.isArray(node.children) ? node.children : []).filter((n): n is Node => !!n && typeof n === 'object')
const words = (node: Node): string => (typeof node.text === 'string' ? node.text : kids(node).map(words).join(''))
const links = (node: Node): Node[] => [...(node.type === 'link' || node.type === 'autolink' ? [node] : []), ...kids(node).flatMap(links)]
const cut = (text: string, most: number) => (text.length > most ? `${text.slice(0, most)}...` : text)

const MOST = 5
// Payload says only that some link is wrong. This names each one, or gives null when all are right.
export const badLinks = (value: unknown): string | null => {
  const bad = links((value as { root?: Node | null } | null | undefined)?.root ?? {}).flatMap((node) => {
    const { linkType, url, doc } = node.fields ?? {}
    if (linkType === 'internal' ? doc?.value : goodUrl(url)) return []
    return `"${cut(words(node), 40)}" (${linkType === 'internal' ? 'no page chosen' : url ? cut(String(url), 60) : 'no address'})`
  })
  if (!bad.length) return null
  const more = bad.length > MOST ? ` and ${bad.length - MOST} more` : ''
  return `Change or remove ${bad.length === 1 ? 'this link' : 'these links'}: ${bad.slice(0, MOST).join('; ')}${more}. ${ALLOWED}`
}

// A body that no editor made: Payload fails on it with an error of the server, or stores it in a draft.
const isNode = (value: unknown): boolean =>
  !!value && typeof value === 'object' && typeof (value as Node).type === 'string' && ((value as Node).children === undefined || (Array.isArray((value as Node).children) && ((value as Node).children as unknown[]).every(isNode)))
const refuseNoText: FieldHook = ({ collection, path, req, value }) => {
  if (value === null || value === undefined || isNode((value as { root?: unknown }).root)) return value
  throw new ValidationError({ collection: collection?.slug, errors: [{ message: 'This text cannot be read. Load the page again and type it once more.', path: path.join('.') }], req }, req.t)
}
const checkBody: RichTextFieldValidation = (value, options) => badLinks(value) ?? richText(value, options)

// Only what guide, visa and legal pages need: no uploads, blocks or embeds. h1 is the page title.
const editor = lexicalEditor({
  features: [
    ParagraphFeature(),
    HeadingFeature({ enabledHeadingSizes: ['h2', 'h3', 'h4'] }),
    BoldFeature(),
    ItalicFeature(),
    UnorderedListFeature(),
    OrderedListFeature(),
    LinkFeature({
      enabledCollections: ['guide-pages', 'pages'],
      maxDepth: 1,
      fields: ({ defaultFields }) =>
        defaultFields.map((f) => {
          if ('name' in f && f.name === 'url') return { ...f, validate: linkUrl } as typeof f
          if ('name' in f && f.name === 'doc') return { ...f, admin: { ...f.admin, description: 'The link shows only once that page is published. Until then visitors see plain words.' } } as typeof f
          return f
        }),
    }),
    FixedToolbarFeature(),
  ],
})

export const richBody = (name: string): Field => ({
  name,
  type: 'richText',
  required: true,
  editor,
  validate: checkBody,
  hooks: { beforeValidate: [refuseNoText] },
  admin: { components: { beforeInput: ['/components/RichTextNotes#PasteHint'], Error: '/components/RichTextNotes#BodyError' } }, // a description would stand below the box
})
