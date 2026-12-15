import path from 'path'
import { APIError, type CollectionConfig } from 'payload'
import { contentAccess, contentStaffField } from '../facts/access'

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024

// Public images only: logos and page pictures (doc 07 4.2). Never student papers.
export const Media: CollectionConfig = {
  slug: 'media',
  ...contentAccess(true),
  upload: {
    // ponytail: local disk, because no cloud project exists yet. A serverless host loses these files,
    // so move to the Supabase Storage adapter before the first deploy that takes uploads.
    staticDir: path.resolve(/* turbopackIgnore: true */ process.env.MEDIA_DIR || 'media'),
    mimeTypes: ['image/png', 'image/jpeg', 'image/webp'], // no SVG: it can carry scripts
    pasteURL: false, // the server never fetches an address a user typed
    crop: false,
    focalPoint: false,
  },
  hooks: {
    beforeOperation: [
      ({ req }) => {
        if (req.file && req.file.size > MAX_IMAGE_BYTES) throw new APIError('Images can be 4 MB at most.', 413, undefined, true)
      },
    ],
  },
  fields: [
    { name: 'alt', type: 'text', required: true },
    {
      name: 'uploadedBy',
      type: 'relationship',
      relationTo: 'users',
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
