import type { S3ClientConfig } from '@aws-sdk/client-s3'

// Student documents live in a private AWS S3 bucket in Ireland, scanned by GuardDuty (doc 06 C11). Until the owner sets
// one up (D-136), these settings are missing and uploads are off: no upload link, no create, no file served, and nothing
// is ever written to local disk or to the database's storage. All four must be set; a partial set counts as off.
// DOCS_S3_ENDPOINT is for tests and local trials against a fake (test/fakeS3.ts) and is refused unless it is loopback.
// In a file of its own, so that src/proxy.ts can read it without loading Payload or the AWS client.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]'])
const agent = { keepAlive: true, maxSockets: 100 }
export const readSettings = (env: Record<string, string | undefined> = process.env) => {
  const { DOCS_S3_BUCKET: bucket, DOCS_S3_REGION: region, DOCS_S3_ACCESS_KEY_ID: accessKeyId, DOCS_S3_SECRET_ACCESS_KEY: secretAccessKey, DOCS_S3_ENDPOINT: endpoint } = env
  if (!bucket || !region || !accessKeyId || !secretAccessKey) return null
  if (endpoint && (!URL.canParse(endpoint) || !LOOPBACK.has(new URL(endpoint).hostname))) return null
  const config: S3ClientConfig = {
    region,
    credentials: { accessKeyId, secretAccessKey }, // never the machine's own AWS login (D-136: IEC has its own role)
    // Otherwise the SDK signs a checksum of an empty body into the browser's upload link, and S3 refuses the file.
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    // As for the images (src/media/storage.ts): a storage that never answers holds nobody for longer than 20 seconds.
    maxAttempts: 2,
    requestHandler: { connectionTimeout: 3_000, requestTimeout: 10_000, throwOnRequestTimeout: true, httpAgent: agent, httpsAgent: agent },
    ...(endpoint ? { endpoint, forcePathStyle: true } : {}),
  }
  return { bucket, config }
}

// Where the browser sends a file: the start of every signed upload link. test/security.headers.test.ts compares the two.
export const uploadOrigin = (env?: Record<string, string | undefined>) => {
  const set = readSettings(env)
  if (!set) return null
  return set.config.endpoint ? new URL(set.config.endpoint as string).origin : `https://${set.bucket}.s3.${set.config.region as string}.amazonaws.com`
}
