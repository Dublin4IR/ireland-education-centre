import { Gutter } from '@payloadcms/ui'
import type { CollectionSlug, DocumentViewServerProps } from 'payload'
// Payload does not export this page, and its comparison has no place for a line of ours. After an upgrade that moves it the build fails here.
import { VersionView } from '../../node_modules/@payloadcms/next/dist/views/Version/index.js'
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
