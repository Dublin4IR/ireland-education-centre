// The functions the tests use; @types/react-dom is not installed.
declare module 'react-dom/server' {
  export const renderToStaticMarkup: (node: import('react').ReactNode) => string
  export const renderToString: (node: import('react').ReactNode) => string
  export const renderToReadableStream: (node: import('react').ReactNode) => Promise<ReadableStream<Uint8Array> & { allReady: Promise<void> }>
}

// Same for the browser entry.
declare module 'react-dom/client' {
  export type Root = { render(element: unknown): void; unmount(): void }
  export function createRoot(container: Element): Root
  export function hydrateRoot(container: Element, element: unknown, options?: { onRecoverableError?: (error: unknown) => void }): Root
}
