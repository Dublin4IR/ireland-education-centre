import { getSettings, getSitemapRows } from '../../../site/data'
import { PILLARS } from '../../../leads/rules'
import { siteUrl } from '../../../siteUrl'

export const dynamic = 'force-dynamic'

// Fixed pages, then only addresses built from published rows the public may read (site/data.ts reads with the access rules on).
const STATIC = ['', '/universities', '/courses', '/scholarships', '/essentials', '/visa', '/guide', '/calculator', '/search', '/corporate/quote', ...PILLARS.map((n) => `/notify/${n}`)]
export async function GET() {
  const [rows, settings] = await Promise.all([getSitemapRows(), getSettings()])
  const paths = [
    ...STATIC,
    ...settings.pillars.map((p) => `/pillars/${p.pillar}`),
    ...rows.partners.map((s) => `/universities/${s}`),
    ...rows.courses.map((s) => `/courses/${s}`),
    ...rows.pages.map((s) => `/pages/${s}`),
  ]
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${paths.map((p) => `<url><loc>${siteUrl}${p}</loc></url>`).join('\n')}\n</urlset>\n`
  return new Response(xml, { headers: { 'content-type': 'application/xml; charset=utf-8' } })
}
