import type React from 'react'

export const metadata = { title: 'Ireland Education Centre' }

export default function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  )
}
