import net from 'node:net'
import { expect, it } from 'vitest'

// The guard in test/setup.ts is what keeps every test on fakes. If it stops working, this fails.
const refused = (socket: net.Socket) =>
  new Promise<string>((resolve) => socket.once('error', (e) => resolve(e.message)).once('connect', () => resolve('connected')))

it('refuses any connection that is not loopback', async () => {
  await expect(refused(net.connect({ host: '93.184.215.14', port: 443 }))).resolves.toMatch(/use a fake/)
  await expect(refused(net.connect(443, 'example.com'))).resolves.toMatch(/use a fake/)
})

it('refuses fetch to the outside too', async () => {
  await expect(fetch('https://example.com')).rejects.toThrow()
})
