import { AsyncLocalStorage } from 'node:async_hooks'
import { Window } from 'happy-dom'
import type { ReactNode } from 'react'
import { renderToReadableStream } from 'react-dom/server'
import type { Browser } from './http'

// For the tests of round 4b that ask for whole pages. A test file wires the fakes up itself (vi.mock must stand in the file).

// One request, as Next sees it: React's `cache` keeps an answer for one page, and nothing that is kept for everybody may read
// the headers or cookies of a request (Next refuses that; here it throws too).
const request = new AsyncLocalStorage<Map<unknown, Map<string, unknown>>>()
const shared = new AsyncLocalStorage<true>()
export const perRequest = <A extends unknown[], R>(fn: (...args: A) => R) => (...args: A): R => {
  const memo = request.getStore()
  if (!memo) return fn(...args)
  if (!memo.has(fn)) memo.set(fn, new Map())
  const [mine, key] = [memo.get(fn)!, JSON.stringify(args)]
  if (!mine.has(key)) mine.set(key, fn(...args))
  return mine.get(key) as R
}

export const kept = new Map<string, unknown>()
export const cacheForAll = {
  unstable_cache:
    (fn: (...a: unknown[]) => Promise<unknown>, keys: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keys, args])
      if (!kept.has(key)) kept.set(key, await shared.run(true, () => fn(...args)))
      return kept.get(key)
    },
  revalidateTag: () => undefined,
}
const guarded = <T,>(ask: () => Promise<T>) => async () => {
  if (shared.getStore()) throw new Error('headers() or cookies() inside the cache for everybody')
  return ask()
}
export const guardedHeaders = <T extends { cookies: () => Promise<unknown>; headers: () => Promise<unknown> }>(real: T) => ({ cookies: guarded(real.cookies), headers: guarded(real.headers) })

// The whole document as text. Parts of the page may be async and may wait inside <Suspense>.
export const drawn = (browser: Browser, make: () => ReactNode | Promise<ReactNode>): Promise<string> =>
  request.run(new Map(), () =>
    browser.visit(async () => {
      const stream = await renderToReadableStream(await make())
      await stream.allReady
      return new Response(stream).text()
    }),
  )

export const parse = (html: string) => {
  const { document } = new Window()
  document.body.innerHTML = html
  for (const code of document.querySelectorAll('script, style')) code.remove()
  return document
}
const words = (el: { textContent: string | null }) => el.textContent!.replace(/\s+/g, ' ').trim()
export const linksIn = (html: string, where: string): Record<string, string | null> => Object.fromEntries([...parse(html).querySelectorAll(`${where} a`)].map((a) => [words(a), a.getAttribute('href')]))
export const buttonsIn = (html: string, where: string): string[] => [...parse(html).querySelectorAll(`${where} button`)].map(words)
export const wordsIn = (html: string, where: string): string => [...parse(html).querySelectorAll(where)].map(words).join(' ')

// Where a page sent the browser instead, or null when it threw nothing.
export const sentTo = async (run: () => Promise<unknown>): Promise<string | null> => {
  try {
    await run()
    return null
  } catch (error) {
    const digest = String((error as { digest?: string }).digest)
    if (!digest.startsWith('NEXT_REDIRECT')) throw error
    return digest.split(';').slice(2, -2).join(';')
  }
}
