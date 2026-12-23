import { expect, it, vi } from 'vitest'

// On Vercel with no bucket set up: images are refused instead of lost with the server's own disk.
vi.hoisted(() => {
  for (const key of Object.keys(process.env)) if (key.startsWith('MEDIA_S3_')) delete process.env[key]
  process.env.VERCEL = '1'
  process.env.SITE_URL ||= 'http://localhost:3000' // needed on Vercel (src/siteUrl.ts)
})
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

const { offTests } = await import('./imagesOff.helpers')
const { imageMode } = await import('../src/media/storage')

it('S4 this file really is off', () => expect(imageMode()).toBe('off'))
offTests()
