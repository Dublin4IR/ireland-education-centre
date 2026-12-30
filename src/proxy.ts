import { NextResponse, type NextRequest } from 'next/server'
import { uploadOrigin } from './documents/settings'

// Payload's admin has one small script without a nonce, which picks light or dark in browsers that do not tell the server
// (Firefox, Safari). This lets exactly that text run. A test fails if a Payload upgrade changes it.
const THEME_SCRIPT = "'sha256-eW4XVtkvWTCtmjlnNAPE5rZMcNdfXCcVtmT7b4zs/SM='"

// The Content-Security-Policy of every answer: only scripts carrying this request's nonce run, so text that slips through
// as HTML cannot act as the reader. Next copies the nonce from the request header onto its own scripts, which works because
// every page is made per request. (Not src/app/global-not-found.tsx, which is built once: its scripts are refused, and it
// needs none.) A new outside address that a page loads or calls has to be added here.
// Styles stay open: pages use style attributes, which no nonce covers, and a nonce would switch 'unsafe-inline' off.
export const policy = (nonce: string, upload = uploadOrigin()) =>
  [
    "default-src 'self'",
    // React's error screens need eval in `next dev`, and only there.
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic' ${THEME_SCRIPT}${process.env.NODE_ENV === 'development' ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    `connect-src 'self'${upload ? ` ${upload}` : ''}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ')

export function proxy(request: NextRequest) {
  const csp = policy(crypto.randomUUID())
  const response = answer(request, csp)
  response.headers.set('content-security-policy', csp)
  return response
}

function answer(request: NextRequest, csp: string) {
  // An address with a broken percent sign (/pages/%ZZ) makes Next fail with a bare 500 before any page runs. It is not
  // a real address, so it is refused here as a bad request.
  try {
    decodeURIComponent(request.nextUrl.pathname)
  } catch {
    return new NextResponse('Bad request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
  // /courses/ is /courses (skipTrailingSlashRedirect in next.config.mjs).
  const url = new URL(request.url)
  // One slash in front: a browser reads //other.example as another site when the address is sent without our host.
  if (/.\/$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/+$/, '').replace(/^\/+/, '/')
    return NextResponse.redirect(url, 308)
  }
  const headers = new Headers(request.headers)
  headers.set('content-security-policy', csp)
  const response = NextResponse.next({ request: { headers } })
  // payload-totp reads the path from this header; without it the 2-step pages redirect forever (its README). It is also its way
  // back after the code, so the query goes with it; not on its own two pages, which it knows by the path alone.
  const { pathname, search } = request.nextUrl
  const asked = pathname.startsWith('/admin/') && !/^\/admin\/(verify|setup)-totp$/.test(pathname)
  response.headers.append('x-pathname', asked ? pathname + search : pathname)
  return response
}
