'use client'
import { useRouter } from 'next/navigation'
import { useEffect, useRef } from 'react'

/**
 * While something is not saved: closing the tab asks first (in the browser's
 * own words), and a link to another page of ours goes through `ask`, which
 * gets what to do once the person has decided.
 */
export function useUnsaved(unsaved: boolean, ask: (go: () => void) => void): void {
  const router = useRouter()
  const latest = useRef({ ask, router })
  useEffect(() => {
    latest.current = { ask, router }
  })
  useEffect(() => {
    if (!unsaved) return
    const closing = (event: BeforeUnloadEvent) => event.preventDefault()
    const clicked = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const link = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null
      if (!link || link.target === '_blank' || link.isContentEditable || link.origin !== window.location.origin) return
      event.preventDefault()
      event.stopPropagation()
      const to = link.pathname + link.search + link.hash
      latest.current.ask(() => latest.current.router.push(to))
    }
    window.addEventListener('beforeunload', closing)
    document.addEventListener('click', clicked, true)
    return () => {
      window.removeEventListener('beforeunload', closing)
      document.removeEventListener('click', clicked, true)
    }
  }, [unsaved])
}
