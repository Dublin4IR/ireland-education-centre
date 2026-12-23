import { expect, it, vi } from 'vitest'

// One setting forgotten, not on Vercel: off too, so a typing error never sends images to a disk without anyone noticing.
vi.hoisted(() => {
  delete process.env.MEDIA_S3_SECRET_ACCESS_KEY
  delete process.env.VERCEL
})
vi.mock('next/headers.js', async () => (await import('./http')).nextHeaders)

const { offTests } = await import('./imagesOff.helpers')
const { imageMode } = await import('../src/media/storage')

it('S4 this file really is half set', () => {
  expect(process.env.MEDIA_S3_BUCKET).toBeTruthy()
  expect(imageMode()).toBe('off')
})
offTests()
