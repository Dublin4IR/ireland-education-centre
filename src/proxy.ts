import { NextResponse, type NextRequest } from 'next/server'

// payload-totp reads the path from this header; without it the 2-step pages redirect forever (its README).
export function proxy(request: NextRequest) {
  const response = NextResponse.next()
  response.headers.append('x-pathname', request.nextUrl.pathname)
  return response
}
