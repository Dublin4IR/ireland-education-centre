import { Gutter } from '@payloadcms/ui'
import type { CollectionSlug, DocumentViewServerProps } from 'payload'
// Payload does not export these pages, and its comparison has no place for a line of ours. After an upgrade that moves them the build fails here.
import { VersionView } from '../../node_modules/@payloadcms/next/dist/views/Version/index.js'
import { VersionsView } from '../../node_modules/@payloadcms/next/dist/views/Versions/index.js'
import { savedBy } from '../facts/changedBy'

// Payload's page of one version, with who saved it above (D-110).
export async function SavedBy(props: DocumentViewServerProps) {
  const { collectionConfig, req } = props.initPageResult
  const line = collectionConfig && (await savedBy(req, collectionConfig.slug as CollectionSlug, String(props.routeSegments.at(-1))))
  return (
    <>
      {line && (
        <Gutter>
          <p style={{ marginTop: '1rem' }}>{line}</p>
        </Gutter>
      )}
      <VersionView {...props} />
    </>
  )
}

// Payload's list of the versions, the last saved one at the top. Payload sorts by the day a version was made and gives a restored one
// the day of the entry itself: what is live now would stand at the bottom, under what it replaced.
export const NewestFirst = (props: DocumentViewServerProps) => <VersionsView {...props} searchParams={{ sort: '-updatedAt', ...props.searchParams }} />
