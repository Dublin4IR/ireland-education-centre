import { readFileSync } from 'node:fs'
import config from '@payload-config'
import { TOTP } from 'otpauth'
import { expect, it } from 'vitest'
import QRCode from '../node_modules/payload-totp/dist/components/QRCode/index.js'

// payload-totp draws the 2-step QR code white on black and leaves it to CSS to turn the colours round: always on a light page, on a
// dark page only when asked. Most phone apps cannot read it white on black, so staff with a dark screen were stuck at their first sign-in.
it('the setup page shows the QR code black on white, on a dark page too', async () => {
  const views = (await config).admin.components.views as unknown as Record<string, { Component: { serverProps: { pluginOptions: object } } }>
  for (const name of ['SetupTOTP', 'SetupTOTPBackslash']) {
    const img = await QRCode({ ...views[name].Component.serverProps.pluginOptions, totp: new TOTP() })
    expect(img.props.className, name).toContain('forceWhiteBackground')
  }
  const css = readFileSync('node_modules/payload-totp/dist/components/QRCode/index.module.css', 'utf8')
  expect(css).toMatch(/html\[data-theme='light'\]\) \.root \{\s*filter: invert\(1\);/)
  expect(css).toMatch(/html\[data-theme='dark'\]\) \.forceWhiteBackground \{\s*background: #000;\s*filter: invert\(1\);/)
})
