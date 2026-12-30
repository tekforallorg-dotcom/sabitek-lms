'use client'
import { useState, useSyncExternalStore } from 'react'
import { preload } from 'react-dom'
import dynamic from 'next/dynamic'
import { usePathname } from 'next/navigation'
import { isShellRoute } from '@/lib/shell-routes'
import { sabiBotRequests, sabiBotRequestsOnServer, subscribeToSabiBot } from '@/lib/sabibot-control'

// The typefaces of the pages outside the shell (app/fonts/fonts.css). Asked for
// ahead of time on those pages, and never on a page in the shell.
const FONTS = [
  new URL('../../app/fonts/instrument-sans-latin.woff2', import.meta.url),
  new URL('../../app/fonts/instrument-serif-latin.woff2', import.meta.url),
  new URL('../../app/fonts/instrument-serif-italic-latin.woff2', import.meta.url),
].map((url) => url.pathname)

// Drawn by the server as before; their code is a file of its own so that the
// pages in the shell, which have neither, do not download it.
const Header = dynamic(() => import('@/components/layout/header'))
const Footer = dynamic(() => import('@/components/layout/footer'))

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
  // These pages bring their own menu and top bar, and have no public footer.
  const inShell = isShellRoute(pathname)
  const botRequests = useSyncExternalStore(subscribeToSabiBot, sabiBotRequests, sabiBotRequestsOnServer)
  // In the shell a named button opens the chat, so its code loads on request.
  // Once a page has shown it, it stays, and a conversation survives the move.
  const wantsBot = !inShell || botRequests > 0
  const [keepBot, setKeepBot] = useState(wantsBot)
  if (wantsBot && !keepBot) setKeepBot(true)

  if (!inShell) {
    for (const href of FONTS) preload(href, { as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' })
  }

  if (!showPublicLayout) {
    return (
      <>
        {children}
        <Toaster />
      </>
    )
  }

  return (
    <div className={inShell ? undefined : 'min-h-screen flex flex-col'}>
      {!inShell && <Header />}
      {inShell ? children : <main className="flex-grow">{children}</main>}
      {!inShell && <Footer />}
      {keepBot && <SabiBot launcher={!inShell} openRequest={botRequests} />}
      <Toaster />
    </div>
  )
}