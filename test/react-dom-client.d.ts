// @types/react-dom is not installed (see react-dom-server.d.ts); test/accountPages.helpers.tsx uses only this.
declare module 'react-dom/client' {
  export function createRoot(container: Element): { render(element: import('react').ReactNode): void; unmount(): void }
}
