'use client'
import Link from 'next/link'
import { useEffect, useState } from 'react'
import { askHome } from '@/adaptive/head-start'
import type { Home } from '@/adaptive/home'
import { chooseOldPage, useOldPage } from '@/adaptive/old-page'
import { plainLink } from '@/adaptive/ui/parts'
import { useWhichPage } from '@/adaptive/which-page'
import OldDashboard from '@/components/institution/OldDashboard'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import HomePage from './HomePage'
import OldPageNote from './OldPageNote'

/**
 * The organisation's home: the one from before, or the one put together for this
 * person. Where the new pages are off, nothing more is asked and the old one
 * opens as it always did. Any doubt is the old one too.
 */
export default function OrganisationHome() {
  const { user, userProfile, menu } = useAuth()
  const wentBack = useOldPage(user?.id)
  const [home, setHome] = useState<Home | null>(null)
  const userId = user?.id
  const which = useWhichPage()

  useEffect(() => {
    // Decided once: a page does not turn into another under somebody's finger.
    if (!userId || wentBack || home || which === 'waiting') return
    if (which === 'old') return setHome({ look: 'old' })
    let gone = false
    askHome(userId).then((answer) => {
      if (!gone) setHome(answer.kind === 'ok' ? answer.data : { look: 'old' })
    })
    return () => { gone = true }
  }, [userId, wentBack, which, home])

  const choose = (old: boolean) => {
    setHome(null)
    chooseOldPage(userId!, old)
    window.scrollTo(0, 0)
  }

  if (wentBack) {
    return (
      <>
        {menu && <OldPageNote onNew={() => choose(false)} />}
        <OldDashboard />
      </>
    )
  }
  if (!home) return <SabiPageLoader text="Opening your home page..." />
  // A learner's page is not this one: somebody taken off the team while it was open.
  if (home.look === 'old' || home.role === 'learner') return <OldDashboard />

  const given = userProfile?.full_name?.trim().split(/\s+/)[0]
  return (
    <HomePage
      userId={userId!}
      first={home}
      name={given && !given.includes('@') ? given : null}
      links={
        <>
          <Link href="/institution/courses" className={plainLink}>Course library</Link>
          {home.role === 'institution_admin' && <Link href="/institution/settings" className={plainLink}>Settings</Link>}
        </>
      }
      onOld={() => choose(true)}
    />
  )
}
