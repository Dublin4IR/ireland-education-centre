import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
  experimental: { globalNotFound: true },
  // src/proxy.ts does it, so that the answer has the headers below. Next's own redirect comes before any header.
  skipTrailingSlashRedirect: true,
  // One copy of Payload for pages and API routes. Bundled, each side gets its own, and Payload is started by whichever is
  // asked first: after a page, the API did not know Payload's own errors and left the wrong fields out of its answer.
  serverExternalPackages: ['payload'],
  // The counted links are /go/<slug> for visitors; the work is done by the endpoint of the same name (src/site/go.ts).
  rewrites: async () => [{ source: '/go/:slug', destination: '/api/go/:slug' }],
  headers: async () => [
    // Every answer. First, because a later rule wins. The Content-Security-Policy is made per request in src/proxy.ts.
    {
      source: '/:path*',
      headers: [
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
      ],
    },
    // The counted links name no page of ours to the other site. Here and not only in src/site/go.ts: a rule above beats
    // what an endpoint sets itself.
    { source: '/go/:slug', headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }] },
    { source: '/api/go/:slug', headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }] },
    // The account pages hold personal data, and some have a one-time token in their address: no shared copy, no search
    // engine, and nothing of the address to any other page.
    {
      source: '/account/:path*',
      headers: [
        { key: 'Cache-Control', value: 'private, no-store' },
        { key: 'X-Robots-Tag', value: 'noindex' },
        { key: 'Referrer-Policy', value: 'no-referrer' },
      ],
    },
  ],
  // The PDF is made by its own process (src/accounts/exportPdf.ts), so Next cannot see what that needs.
  outputFileTracingIncludes: {
    '/api/**': ['./src/accounts/makePdf.mjs', './src/accounts/fonts/*.{ttf,otf}', './node_modules/@myriaddreamin/typst-ts-node-compiler*/**'],
  },
})
