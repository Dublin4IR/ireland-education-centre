import path from 'path'
import { APIError, type CollectionAfterErrorHook, type CollectionConfig, type Where } from 'payload'
import { contentAccess, contentStaffField, livePartner } from '../facts/access'
import { refuseIfLinked } from '../facts/refuseDelete'
import { imageMode, storedName } from '../media/storage'

type Handler = NonNullable<Exclude<CollectionConfig['upload'], boolean | undefined>['handlers']>[number]

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
const WRONG_KIND = 'This kind of file cannot be used. Save the picture as PNG, JPG or WebP, and choose it again.'

// Public is only the logo of a partner the public may see that gave permission. One partner has to pass all of it: Payload
// checks the parts on the same row of the join.
const PUBLIC_LOGO: Where = { and: [...livePartner('logoOf.'), { 'logoOf.logoPermissionOn': { exists: true } }] }
const rules = contentAccess(PUBLIC_LOGO)

// Payload answers "Invalid MIME type: image/heic." to a picture from an iPhone.
const sayWhatFits: CollectionAfterErrorHook = ({ error }) => {
  const { data } = error as { data?: { errors?: { message: string; path: string }[] } }
  for (const one of data?.errors ?? []) if (one.path === 'file' && /MIME type|File type/.test(one.message)) one.message = WRONG_KIND // the answer holds these same rows
}

// Logos (doc 07 4.2). Never student papers.
export const Media: CollectionConfig = {
  slug: 'media',
  ...rules,
  disableDuplicate: true, // the copy would be a row without a file of its own
  upload: {
    // Only a laptop with no bucket set up writes here; everywhere else files go to Supabase Storage (src/media/storage.ts).
    staticDir: path.resolve(/* turbopackIgnore: true */ process.env.MEDIA_DIR || 'media'),
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp'], // no SVG: it can carry scripts
    pasteURL: false, // the server never fetches an address a user typed
    crop: false,
    focalPoint: false,
    // Runs before the storage plugin's handler. Payload has looked the image up by the read rule, but for Admin and Editor, who
    // may read every row, it looks nothing up, and the plugin would serve any key in the bucket.
    handlers: [
      (async (req, { params }) => {
        if ('clientUploadContext' in params) return // not a visitor: Payload fetching a browser upload, which images do not have
        const there = async (...and: Where[]) => (await req.payload.db.count({ collection: 'media', req, where: { and: [{ filename: { equals: params.filename } }, ...and] } })).totalDocs > 0
        const readsAll = (await rules.access!.read!({ req })) === true
        // Each `?something`, and each other spelling of the address (`%74` opens as `t`), would be a new entry in Vercel's cache,
        // filled from Supabase. Our pages write it one way only, the way Payload makes `url`. /admin adds a date to its thumbnails.
        const other = req.href !== `${req.origin}/api/media/file/${encodeURIComponent(params.filename)}`
        if (other && !readsAll) return new Response(null, { status: 404 })
        const isPublic = !readsAll || (await there(PUBLIC_LOGO))
        if (!isPublic && !(await there())) return new Response(null, { status: 404 })
        // Vercel's CDN keeps public images for a day, which spares Supabase's free egress. It keeps by the address alone, so what
        // only staff may open must never get in. The route file takes the header off an error.
        req.responseHeaders = new Headers(req.responseHeaders)
        req.responseHeaders.set('Cache-Control', isPublic && !other ? 'public, max-age=3600, s-maxage=86400' : 'private, no-store')
      }) as Handler,
    ],
  },
  hooks: {
    beforeDelete: [refuseIfLinked('logo', 'partners')],
    // Payload answers 403 for a file the read rule hides, which would tell that it is there.
    afterError: [sayWhatFits, ({ error, req }) => (req.routeParams?.filename && 'status' in error && error.status === 403 ? { status: 404, response: { errors: [{ message: 'Not Found' }] } } : undefined)],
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
    // For PUBLIC_LOGO only. `virtual` keeps it out of every read, so it costs nothing, and out of visitors' filters.
    { name: 'logoOf', type: 'join', collection: 'partners', on: 'logo', virtual: true, access: { read: () => false }, admin: { hidden: true } },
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
