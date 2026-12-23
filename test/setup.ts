import { useFakeImages } from './fakeImages'
import { useFakeS3 } from './fakeS3'
import { databaseOf } from './databases.global'
import crypto from 'node:crypto'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { expect } from 'vitest'

// Local defaults; CI sets its own.
if (!process.env.DATABASE_URL) process.loadEnvFile('.env.example')
process.env.DATABASE_URL = databaseOf(process.env.VITEST_POOL_ID!)

// Tests make and sign in hundreds of people, and the password hash was most of the work: 1,000 rounds here in place of
// 600,000. The files that check or time the real one keep it.
const REAL_HASH = /\/(perf\.|integration\.accounts\.)/
const pbkdf2 = crypto.pbkdf2
crypto.pbkdf2 = (password, salt, rounds, ...rest) => pbkdf2(password, salt, REAL_HASH.test(expect.getState().testPath!) ? rounds : 1000, ...rest)
syncBuiltinESMExports()

// Student documents go to a fake S3 on loopback (test/fakeS3.ts); test/security.documentsOff.test.ts clears this again.
await useFakeS3()
// Images go to a fake Supabase bucket (test/fakeImages.ts); the imagesOff, imagesHalfSet and imagesDisk files clear or change this.
await useFakeImages()

// Uploaded test files stay out of the repo; the media test removes this folder.
process.env.MEDIA_DIR = path.join(os.tmpdir(), `iec-media-test-${process.pid}`)

// Mock-services rule: no test may reach the real network. Loopback and unix sockets only.
const LOCAL = new Set(['127.0.0.1', '::1', 'localhost'])
const realConnect = net.Socket.prototype.connect
net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]) {
  // net.connect passes [[options, cb]]; https and undici pass (options) or (port, host).
  const [first, second] = (Array.isArray(args[0]) ? args[0] : args) as [unknown, unknown]
  const host = typeof first === 'object' && first ? (first as { host?: string }).host : (second as string | undefined)
  if (typeof host === 'string' && !LOCAL.has(host)) {
    process.nextTick(() => this.destroy(new Error(`test tried to reach ${host}: use a fake`)))
    return this
  }
  return realConnect.apply(this, args as never)
} as typeof net.Socket.prototype.connect
