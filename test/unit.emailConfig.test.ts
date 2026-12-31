import type { EmailAdapter } from 'payload'
import { expect, it, vi } from 'vitest'

// Without this line in src/payload.config.ts every email would stay in the log and all other tests would still be green.
it.each([['a-key', 'resend'], ['', undefined]])('with the key %j the site sends through %s', async (key, name) => {
  vi.stubEnv('RESEND_API_KEY', key)
  vi.resetModules()
  const { email } = await (await import('../src/payload.config')).default
  vi.unstubAllEnvs()
  const adapter = (email as EmailAdapter | undefined)?.({} as never)
  expect(adapter?.name).toBe(name)
  if (key) expect(adapter?.defaultFromAddress).toBe('info@mail.irelandeducation.ie')
})
