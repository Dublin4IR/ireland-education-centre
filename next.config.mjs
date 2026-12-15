import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
  // The PDF is made by its own process (src/accounts/exportPdf.ts), so Next cannot see what that needs.
  outputFileTracingIncludes: {
    '/api/**': ['./src/accounts/makePdf.mjs', './src/accounts/fonts/*.{ttf,otf}', './node_modules/@myriaddreamin/typst-ts-node-compiler*/**'],
  },
})
