import { createRequire } from 'node:module'

// The loader writes only to this computer unless told otherwise (M4). It judges the host, port and database that
// pg itself will use: pg's own parser, the ?host= and ?port= parameters, and the PG* variables when the address
// leaves them out. It prints only those three, never the password. If the address does not read cleanly (for
// example a "/" or "#" in an unencoded password), it prints none of it.
const ConnectionParameters = createRequire(import.meta.url)('pg/lib/connection-parameters') as new (c: { connectionString: string }) => {
  host: string
  port: number
  database: string
}
const LOCAL = new Set(['127.0.0.1', '::1', 'localhost'])
const isLocal = (host: string) => host.split(',').every((h) => LOCAL.has(h.trim().toLowerCase()) || h.trim().startsWith('/')) // /path = unix socket

export const dbTarget = (url: string | undefined, allowRemote: boolean): string => {
  if (!url) throw new Error('DATABASE_URL is not set.')
  const unreadable = new Error('DATABASE_URL cannot be read cleanly, so none of it is printed. Percent-encode special characters in the password (/ becomes %2F, # becomes %23).')
  let pg: { host: string; port: number; database: string }
  try {
    // A "/", "?" or "#" in the password ends the authority early, which leaves an "@" in what follows it.
    const m = /^postgres(?:ql)?:\/\/([^/?#]*)([^]*)$/.exec(url)
    if (!m || m[2].includes('@')) throw unreadable
    pg = new ConnectionParameters({ connectionString: url })
    if (!pg.host || Number.isNaN(pg.port) || !pg.database) throw unreadable
  } catch {
    throw unreadable
  }
  const target = `${pg.host}:${pg.port}/${pg.database}`
  if (!isLocal(pg.host) && !allowRemote)
    throw new Error(`Refusing to write to ${target}: it is not on this computer. Add --allow-remote only if that is meant.`)
  return target
}
