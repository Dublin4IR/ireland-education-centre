import { NextResponse, type NextRequest } from 'next/server'

// payload-totp reads the path from this header; without it the 2-step pages redirect forever (its README).
export function proxy(request: NextRequest) {
  // An address with a broken percent sign (/pages/%ZZ) makes Next fail with a bare 500 before any page runs. It is not
  // a real address, so it is refused here as a bad request.
  try {
    decodeURIComponent(request.nextUrl.pathname)
  } catch {
    return new NextResponse('Bad request', { status: 400, headers: { 'content-type': 'text/plain; charset=utf-8' } })
  }
  // /courses/ is /courses (skipTrailingSlashRedirect in next.config.mjs).
  const url = new URL(request.url)
  if (/.\/$/.test(url.pathname)) {
    url.pathname = url.pathname.replace(/\/+$/, '')
    return NextResponse.redirect(url, 308)
  }
  const response = NextResponse.next()
  response.headers.append('x-pathname', request.nextUrl.pathname)
  return response
}
