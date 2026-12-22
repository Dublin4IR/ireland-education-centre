import type { MetadataRoute } from 'next'
import { siteUrl } from '../siteUrl'

// Made once at build time: it reads no database and no request, so a sent Host header cannot change it, and a Vercel
// deployment is built with its own SITE_URL. /account and /admin are left out on purpose: they send noindex, which a
// crawler can only see on a page it may open.
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: ['/', '/api/media/file/'], disallow: ['/api/', '/go/', '/search?'] },
    sitemap: `${siteUrl}/sitemap.xml`,
  }
}
