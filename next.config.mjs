import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
  experimental: { globalNotFound: true },
  // The counted links are /go/<slug> for visitors; the work is done by the endpoint of the same name (src/site/go.ts).
  rewrites: async () => [{ source: '/go/:slug', destination: '/api/go/:slug' }],
  // The PDF is made by its own process (src/accounts/exportPdf.ts), so Next cannot see what that needs.
  outputFileTracingIncludes: {
    '/api/**': ['./src/accounts/makePdf.mjs', './src/accounts/fonts/*.{ttf,otf}', './node_modules/@myriaddreamin/typst-ts-node-compiler*/**'],
  },
})
