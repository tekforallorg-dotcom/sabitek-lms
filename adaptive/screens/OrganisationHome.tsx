'use client'
import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import { viewOf } from '@/adaptive/blocks/views'
import type { Change, Preference } from '@/adaptive/contract/types'
import type { Changed, Home, HomeBlock, NewHome } from '@/adaptive/home'
import { chooseOldPage, useOldPage } from '@/adaptive/old-page'
import { plainLink, Title } from '@/adaptive/ui/parts'
import OldDashboard from '@/components/institution/OldDashboard'
import { SabiPageLoader } from '@/components/ui/SabiLoader'
import { useAuth } from '@/hooks/useAuth'
import { answerOf, askServer } from '@/lib/ask-server'
import { greeting } from '@/lib/instructor-home/plain'
import { supabase } from '@/lib/supabase'
import ChangePage from './ChangePage'

/** What the page is put together for, besides who is asking. */
function here(): string {
  const line = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  const slow = line?.saveData || /2g$/.test(line?.effectiveType ?? '')
  return `/api/home?device=${window.innerWidth < 768 ? 'phone' : 'computer'}${slow ? '&slow=1' : ''}`
}

export type Ask = { changes: Change[] } | { wish: string } | { undo: Preference | null }

/** The old page is not kept waiting longer than this to hear whether there is a new one. */
const PATIENCE_MS = 3_000

/**
 * The organisation's home: the one from before, or the one put together for this
 * person. Where the new pages are off, nothing more is asked and the old one
 * opens as it always did. Any doubt is the old one too.
 */
export default function OrganisationHome() {
  const { user, menu } = useAuth()
  const wentBack = useOldPage(user?.id)
  const [home, setHome] = useState<Home | null>(null)
  const userId = user?.id
  // Decided once: a page does not turn into another under somebody's finger.
  const isNew = menu === undefined ? null : menu !== null

  useEffect(() => {
    if (!userId || wentBack || home) return
    if (isNew === false) return setHome({ look: 'old' })
    if (isNew === null) {
      const wait = setTimeout(() => setHome({ look: 'old' }), PATIENCE_MS)
      return () => clearTimeout(wait)
    }
    let gone = false
    askServer<Home>(here()).then((answer) => {
      if (!gone) setHome(answer.kind === 'ok' ? answer.data : { look: 'old' })
    })
    return () => { gone = true }
  }, [userId, wentBack, isNew, home])

  const choose = (old: boolean) => {
    setHome(null)
    chooseOldPage(userId!, old)
    window.scrollTo(0, 0)
  }

  if (wentBack) {
    return (
      <>
        {menu && (
          <div className="border-b border-gray-200 bg-white">
            <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 px-4 text-base text-gray-600 sm:px-6 lg:px-8">
              You are on the old page.
              <button type="button" className={plainLink} onClick={() => choose(false)}>Use the new page</button>
            </div>
          </div>
        )}
        <OldDashboard />
      </>
    )
  }
  if (!home) return <SabiPageLoader text="Opening your home page..." />
  return home.look === 'old' ? <OldDashboard /> : <NewPage first={home} onOld={() => choose(true)} />
}

function NewPage({ first, onOld }: { first: NewHome; onOld: () => void }) {
  const { userProfile } = useAuth()
  const [home, setHome] = useState(first)
  const [done, setDone] = useState<{ told: string; before: Preference | null; undoable: boolean } | null>(null)
  const [open, setOpen] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const changed = useRef(false)

  const ask = useCallback(async (body: Ask): Promise<'done' | 'cannot' | 'unclear' | 'failed'> => {
    const answer = await answerOf<Changed>(async (signal) => {
      const { data } = await supabase.auth.getSession()
      if (!data.session) return null
      return fetch(here(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${data.session.access_token}` },
        body: JSON.stringify(body),
        signal,
      })
    })
    if (answer.kind !== 'ok') return 'failed'
    if (!answer.data.understood) return answer.data.why
    changed.current = true
    setHome(answer.data.home)
    setDone({ told: answer.data.told, before: answer.data.before, undoable: !('undo' in body) })
    return 'done'
  }, [])

  const undo = async () => {
    if (!done) return
    if ((await ask({ undo: done.before })) === 'failed') setDone({ ...done, told: 'That could not be undone just now. Please try again.' })
  }

  const given = userProfile?.full_name?.trim().split(/\s+/)[0]
  const name = given && !given.includes('@') ? given : null
  const { plan, words, organisation, choices } = home
  const titleOf = (id: string) => choices.find((choice) => choice.id === id)?.title ?? ''
  const hello = greeting(new Date().getHours())

  return (
    <div className="min-h-screen bg-gray-50">
      <main className="mx-auto max-w-7xl px-4 pb-24 pt-8 sm:px-6 sm:pt-10 lg:px-8" style={plan.text === 'large' ? { zoom: 1.15 } : undefined}>
        <p className="mb-2 break-words text-lg text-gray-600">{organisation.name}</p>
        {name ? (
          <Title as="h1" size="text-4xl sm:text-5xl">{`${hello}, ${name}`}</Title>
        ) : (
          <h1 className="text-4xl font-medium tracking-tight text-gray-900 sm:text-5xl">{hello}</h1>
        )}

        <div className="mt-8 grid grid-cols-1 gap-x-6 gap-y-10 md:grid-cols-2">
          {plan.blocks.map(({ id, size }) => {
            const figures = home.figures[id as HomeBlock]
            const View = viewOf(id as HomeBlock)
            return (
              <div key={id} className={`min-w-0 ${size === 'full' ? 'md:col-span-2' : ''}`}>
                {figures ? (
                  <View figures={figures} title={titleOf(id)} words={words} />
                ) : (
                  <div role="alert" className="rounded-xl border border-gray-200 bg-white px-5 py-6 text-base text-gray-600 sm:px-8">
                    {titleOf(id) ? `“${titleOf(id)}” could not be loaded.` : 'We could not work out your next step.'}{' '}
                    <button type="button" className={plainLink} onClick={() => window.location.reload()}>Try again</button>
                  </div>
                )}
              </div>
            )
          })}
        </div>

        <nav aria-label="More" className="mt-10 flex flex-wrap items-center gap-x-8 border-t border-gray-200 pt-4">
          <button ref={opener} type="button" className={plainLink} onClick={() => { setDone(null); changed.current = false; setOpen(true) }}>Change this page</button>
          <Link href="/institution/courses" className={plainLink}>Course library</Link>
          {home.role === 'institution_admin' && <Link href="/institution/settings" className={plainLink}>Settings</Link>}
          <button type="button" className={plainLink} onClick={onOld}>Use the old page</button>
        </nav>
      </main>

      {open && (
        <ChangePage
          home={home}
          ask={ask}
          onClose={() => {
            setOpen(false)
            opener.current?.focus({ preventScroll: true })
            // What changed is at the top, and this button is not.
            if (changed.current) window.scrollTo(0, 0)
          }}
        />
      )}
      <div role="status" className="pointer-events-none fixed inset-x-0 bottom-6 z-40 flex justify-center px-4">
        {done && !open && (
          <div className="pointer-events-auto flex flex-wrap items-center gap-x-5 rounded-xl border border-gray-200 bg-white px-5 py-2 text-base text-gray-900 shadow-sm">
            {done.told}
            {done.undoable && <button type="button" className={plainLink} onClick={undo}>Undo</button>}
            <button type="button" className="min-h-11 text-base text-gray-600 hover:text-gray-900 cursor-pointer" onClick={() => setDone(null)}>Close</button>
          </div>
        )}
      </div>
    </div>
  )
}

