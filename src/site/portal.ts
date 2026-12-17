// Where the public pages send people for the student pages (src/app/(frontend)/account/). `open: false` takes every one
// of these buttons and links off the site. Nothing here writes: "save" opens a page that asks first.
export const PORTAL = {
  open: true,
  signIn: '/account/sign-in',
  book: '/account/consultations',
  save: (kind: 'course' | 'scholarship', id: string) => `/account/saved?${kind}=${id}`,
  apply: (course: string) => `/account/applications/new?course=${course}`,
}
