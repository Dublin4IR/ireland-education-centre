import { redirect } from 'next/navigation'
import type { AdminViewServerProps } from 'payload'

// Payload lets a visitor through to a view of our own, so each view calls this first, before it reads anything: without a login
// to the sign-in page, and after the code back here, query included. The path is fixed by the view and only the query is from the
// address, so no other page or site can come out. An older `redirect` is dropped, as Payload does on its own pages.
export const askLogin = ({ initPageResult, searchParams = {} }: AdminViewServerProps, path: `/admin/${string}`): void => {
  if (initPageResult.req.user) return
  const query = Object.entries(searchParams).flatMap(([key, value]) => (key === 'redirect' ? [] : [value ?? []].flat().map((one) => [key, one])))
  redirect(`/admin/login?${new URLSearchParams({ redirect: path + (query.length ? `?${new URLSearchParams(query)}` : '') })}`)
}
