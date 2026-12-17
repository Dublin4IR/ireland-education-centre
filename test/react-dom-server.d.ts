// The one function the tests use; @types/react-dom is not installed.
declare module 'react-dom/server' {
  export const renderToStaticMarkup: (node: import('react').ReactNode) => string
}

// Same for the browser entry, used by the privacy form test.
declare module 'react-dom/client' {
  export type Root = { render(element: unknown): void; unmount(): void }
  export function createRoot(container: Element): Root
}
