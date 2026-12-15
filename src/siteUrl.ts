// Where links in emails point. Never built from the request's Host header, which the sender controls.
const fromEnv = process.env.SITE_URL?.replace(/\/+$/, '')
if (!fromEnv && process.env.VERCEL) throw new Error('SITE_URL is not set (see .env.example)')
export const siteUrl = fromEnv || 'http://localhost:3000'
