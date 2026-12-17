// The one function the tests use; @types/react-dom is not installed.
declare module 'react-dom/server' {
  export const renderToStaticMarkup: (node: import('react').ReactNode) => string
}
