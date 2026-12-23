import path from 'path'
import { APIError, type CollectionConfig } from 'payload'
import { contentAccess, contentStaffField } from '../facts/access'
import { imageMode, storedName } from '../media/storage'

type Handler = NonNullable<Exclude<CollectionConfig['upload'], boolean | undefined>['handlers']>[number]

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024

// Public images only: logos and page pictures (doc 07 4.2). Never student papers.
export const Media: CollectionConfig = {
  slug: 'media',
  ...contentAccess(true),
  disableDuplicate: true, // the copy would be a row without a file of its own
  upload: {
    // Only a laptop with no bucket set up writes here; everywhere else files go to Supabase Storage (src/media/storage.ts).
    staticDir: path.resolve(/* turbopackIgnore: true */ process.env.MEDIA_DIR || 'media'),
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp'], // no SVG: it can carry scripts
    pasteURL: false, // the server never fetches an address a user typed
    crop: false,
    focalPoint: false,
    // Runs before the storage plugin's handler. Everyone may read every row, so Payload looks none up, and the plugin would
    // serve any key in the bucket.
    handlers: [
      (async (req, { params }) => {
        if ('clientUploadContext' in params) return // not a visitor: Payload fetching a browser upload, which images do not have
        const row = await req.payload.db.findOne({ collection: 'media', req, where: { filename: { equals: params.filename } } })
        if (!row) return new Response(null, { status: 404 })
      }) as Handler,
    ],
    // Vercel's CDN keeps images for a day, which spares Supabase's free egress. A bad range (416) has no type and is not kept.
    modifyResponseHeaders: ({ headers }) => {
      if (headers.has('content-type')) headers.set('Cache-Control', 'public, max-age=3600, s-maxage=86400')
      return headers
    },
  },
  hooks: {
    beforeOperation: [
      ({ args, operation, req }) => {
        if (operation !== 'create' && operation !== 'update' && operation !== 'delete') return
        // The storage plugin works from the answer, so a trimmed one would leave a row without its file, or a file without its row.
        const whole = { ...args, select: undefined }
        if (operation === 'delete') return whole
        if (req.file) {
          if (imageMode() === 'off') throw new APIError('Image storage is not set up, so images cannot be uploaded yet.', 503, undefined, true)
          if (operation === 'update' && !('id' in args && args.id)) throw new APIError('A file can replace one image at a time.', 400, undefined, true)
          if (req.file.size > MAX_IMAGE_BYTES) throw new APIError('Images can be 4 MB at most.', 413, undefined, true)
          req.file = { ...req.file, name: storedName(req.file.name) }
        }
        delete req.query?.uploadEdits // an edit in the address would store the old file again, past the checks above
        // Where the file goes is never the caller's choice.
        const data = { ...(args as { data?: Record<string, unknown> }).data }
        delete data.prefix
        delete data._objectKey
        return { ...whole, data }
      },
    ],
  },
  fields: [
    { name: 'alt', type: 'text', required: true },
    {
      name: 'uploadedBy',
      type: 'relationship',
      relationTo: 'users',
      maxDepth: 0, // payload-totp looks the person up on a second connection, and uploads at the same time would block each other
      access: { read: contentStaffField, create: () => false, update: () => false },
      admin: { readOnly: true },
      hooks: {
        beforeChange: [
          ({ req, operation, value }) => (operation === 'create' ? (req.user?.collection === 'users' ? req.user.id : null) : value),
        ],
      },
    },
  ],
}
