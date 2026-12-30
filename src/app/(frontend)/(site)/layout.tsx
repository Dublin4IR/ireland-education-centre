import type React from 'react'
import { SiteShell } from '../../../site/SiteShell'

export default async function SiteLayout({ children }: { children: React.ReactNode }) {
  return SiteShell({ children, site: true })
}
