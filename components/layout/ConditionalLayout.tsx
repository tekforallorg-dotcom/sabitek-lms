'use client'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import Header from '@/components/layout/header'
import Footer, { SlimFooter } from '@/components/layout/footer'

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
  // Where people run their organisation or teach: a place to work, not the website. Applying comes before that.
  const isWorkplace = /^\/(institution|instructor)(\/|$)/.test(pathname ?? '') && !pathname?.startsWith('/institution/apply')

  if (!showPublicLayout) {
    return (
      <>
        {children}
        <Toaster />
      </>
    )
  }

  if (isWorkplace) {
    return (
      <div className="flex min-h-screen flex-col bg-gray-50">
        <Header />
        {/* A page as tall as the screen is as tall as what the header (65px) and the footer (57px) leave of it: nothing to scroll where there is nothing more. */}
        <main className="flex-grow [&_.min-h-screen]:min-h-[calc(100svh-122px)]">
          {children}
        </main>
        <SlimFooter />
        <SabiBot />
        <Toaster />
      </div>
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