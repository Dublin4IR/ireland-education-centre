import { Window } from 'happy-dom'

// A fake browser around the test, as `@vitest-environment happy-dom` gives it, but with Node's own Request, Headers, fetch and so on:
// the fake ones drop the Cookie and Origin headers, and then the real API in the same test knows nobody. Import this file first.
const KEEP = new Set(['Request', 'Response', 'Headers', 'fetch', 'FormData', 'Blob', 'File', 'URL', 'URLSearchParams', 'AbortController', 'AbortSignal', 'EventTarget', 'MessagePort', 'MessageChannel', 'performance', 'crypto', 'console', 'Buffer', 'process', 'global', 'globalThis', 'constructor'])
const TAKE = new Set(['Event', 'CustomEvent', 'ErrorEvent', 'navigator', 'sessionStorage', 'localStorage', 'Storage'])
const window = new Window({ url: 'http://localhost:3000/admin' })
const names = new Set<string>()
for (let at: object = window; at && at !== Object.prototype; at = Object.getPrototypeOf(at)) for (const name of Object.getOwnPropertyNames(at)) names.add(name)
for (const name of names) {
  if (KEEP.has(name) || (name in globalThis && !TAKE.has(name))) continue
  const value = (window as unknown as Record<string, unknown>)[name]
  if (value === undefined || name.startsWith('_')) continue
  const bound = typeof value === 'function' && !value.prototype ? value.bind(window) : value
  Object.defineProperty(globalThis, name, { value: bound, configurable: true, writable: true })
}
for (const name of ['window', 'self', 'top', 'parent']) Object.defineProperty(globalThis, name, { value: globalThis, configurable: true, writable: true })
