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
import type { Field, TextFieldSingleValidation } from 'payload'

// Payload's own check accepts any address, "javascript:" included, and leaves the cleaning to whoever renders it.
const linkUrl: TextFieldSingleValidation = (value, { siblingData }) => {
  if ((siblingData as { linkType?: string }).linkType === 'internal') return true
  return /^(https:\/\/[^\s\\]+|mailto:[^\s\\]+|tel:\+?[\d-]+|\/(?![/\\])[^\s\\]*|#[\w-]+)$/.test(value ?? '') || 'Use an https:// address, mailto:, tel: or a page on this site starting with /.'
}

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
        defaultFields.map((f) => ('name' in f && f.name === 'url' ? ({ ...f, validate: linkUrl } as typeof f) : f)),
    }),
    FixedToolbarFeature(),
  ],
})

export const richBody = (name: string): Field => ({ name, type: 'richText', required: true, editor })
