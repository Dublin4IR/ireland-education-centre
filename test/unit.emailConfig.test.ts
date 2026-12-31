import type { EmailAdapter } from 'payload'
import { expect, it, vi } from 'vitest'

// Without this line in src/payload.config.ts no email would be sent and all other tests would still be green.
it.each([['a-key', 'resend'], ['', 'console']])('with the key %j the email adapter is %s', async (key, name) => {
  vi.stubEnv('RESEND_API_KEY', key)
  vi.resetModules()
  const { email } = await (await import('../src/payload.config')).default
  vi.unstubAllEnvs()
  const adapter = (email as EmailAdapter | undefined)?.({} as never)
  expect(adapter?.name).toBe(name)
  if (key) expect(adapter?.defaultFromAddress).toBe('info@mail.irelandeducation.ie')
})

// Payload's own stand-in writes address and subject into the log. `isOff` and the job `unused-accounts` know the site without a service by the name 'console'.
it('without a key an email leaves one line in the log, with no address and no subject', async () => {
  vi.stubEnv('RESEND_API_KEY', '')
  vi.resetModules()
  const { email } = await (await import('../src/payload.config')).default
  vi.unstubAllEnvs()
  const said: unknown[] = []
  const logger = { info: (line: unknown) => said.push(line) }
  await (email as EmailAdapter | undefined)?.({ payload: { logger } } as never).sendEmail({ to: 'mary@company.ie', subject: 'You are invited', html: 'https://site/join?token=abc' })
  expect(said).toEqual(['an email was not sent: this site has no email service'])
})
