'use client'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import Header from '@/components/layout/header'
import Footer from '@/components/layout/footer'

// The chat button sits on every page but nobody needs it to read the page.
// Loading it after the page is interactive keeps the chat panel, its Markdown
// renderer and the learning stats out of the first download.
const SabiBot = dynamic(() => import('@/components/chat/sabibot'), { ssr: false })
import { Toaster } from '@/components/ui/toast'
import { ReactNode } from 'react'

export default function ConditionalLayout({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  const isAdminRoute = pathname?.startsWith('/admin')
  const isAuthRoute = pathname?.startsWith('/auth')
  const showPublicLayout = !isAdminRoute && !isAuthRoute

  if (!showPublicLayout) {
    return (
      <>
        {children}
        <Toaster />
      </>
    )
  }

  return (
    <div className="min-h-screen flex flex-col">
      <Header />
      <main className="flex-grow">
        {children}
      </main>
      <Footer />
      <SabiBot />
      <Toaster />
    </div>
  )
}