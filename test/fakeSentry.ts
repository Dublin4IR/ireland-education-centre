import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

// A stand-in for Sentry on loopback, so no test reaches the real one. It takes what the envelope endpoint takes
// (develop.sentry.dev/sdk/foundations/envelopes, read 23 Dec 2026): POST /api/<project>/envelope/, JSON lines, the DSN in the first.
type Frame = { filename: string; function?: string; lineno: number; in_app: boolean }
export type Event = {
  event_id: string
  environment: string
  transaction?: string
  tags: { digest?: string }
  fingerprint: string[]
  exception: { values: { type: string; value: string; stacktrace?: { frames: Frame[] } }[] }
}
export const reports: Event[] = []
export const raw: string[] = [] // everything that left, headers too

let answer: number | 'never' = 200
const waiting = new Set<ServerResponse>()
export const sentryAnswers = (how: number | 'never') => void (answer = how)

const server = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  raw.push(`${req.method} ${req.url}\n${JSON.stringify(req.headers)}\n${body}`)
  const [head, item, event] = body.split('\n').map((line) => JSON.parse(line))
  const right = req.method === 'POST' && req.url === '/api/42/envelope/' && head.dsn === process.env.SENTRY_DSN && item.type === 'event' && head.event_id === event.event_id
  if (right) reports.push(event)
  if (answer === 'never') return void waiting.add(res)
  res.writeHead(right ? answer : 400).end('{}')
})

export const useFakeSentry = async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  server.unref()
  process.env.SENTRY_DSN = `http://fakekey@127.0.0.1:${(server.address() as AddressInfo).port}/42`
}
export const stopFakeSentry = () => {
  delete process.env.SENTRY_DSN
  server.closeAllConnections()
  server.close()
}
export const clearReports = () => {
  answer = 200
  reports.length = raw.length = 0
}
