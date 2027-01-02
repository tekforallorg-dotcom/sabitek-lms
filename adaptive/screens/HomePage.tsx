'use client'
import { SlidersHorizontal } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { getAs, here, postAs, type Ask } from '@/adaptive/ask'
import { onlyTheirs, placeOf, samePlace, type Heard, type HomePath } from '@/adaptive/belongs'
import { OnlyStep } from '@/adaptive/blocks/next_step/view'
import { viewOf, type PageTools } from '@/adaptive/blocks/views'
import type { Preference } from '@/adaptive/contract/types'
import type { Changed, Home, HomeBlock, NewHome } from '@/adaptive/home'
import { plainLink, Title } from '@/adaptive/ui/parts'
import { revalidateHomeRoute } from '@/hooks/useAuth'
import { greeting } from '@/lib/instructor-home/plain'
import ChangePage from './ChangePage'

interface Props {
  userId: string
  /** Where this page is. */
  at: HomePath
  first: NewHome
  /** As they are greeted. null: no name to greet them by. */
  name: string | null
  /** Beside the greeting. */
  beside?: ReactNode
  /** Their page is another one now: another role or organisation, the old page, or somewhere else. */
  onOther: (heard: Heard) => void
}

/** The page put together for somebody, whoever they are: a greeting, its blocks, and what can be changed about it. */
export default function HomePage({ userId, at, first, name, beside, onOther }: Props) {
  const [home, setHome] = useState(first)
  const [done, setDone] = useState<{ told: string; before: Preference | null; undoable: boolean } | null>(null)
  const [open, setOpen] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const opener = useRef<HTMLButtonElement>(null)
  const changed = useRef(false)
  /** Goes up with every change of theirs: figures asked for before one do not undo it. */
  const turn = useRef(0)

  /** False once it is not on the screen: an answer that comes later is for nobody. */
  const shown = useRef(true)
  useEffect(() => {
    shown.current = true
    return () => {
      shown.current = false
    }
  }, [])

  /** What the server said, if it is still this page's. False: nothing could be shown, and what is there stays. */
  const take = useCallback((heard: Heard): boolean => {
    if (heard.kind === 'failed' || !shown.current) return false
    if (heard.kind === 'home' && heard.home.look === 'new' && samePlace(placeOf(heard.home), placeOf(first))) setHome(heard.home)
    else onOther(heard)
    return true
  }, [first, onOther])

  const ask = useCallback(async (body: Ask): Promise<'done' | 'cannot' | 'unclear' | 'failed'> => {
    turn.current += 1
    const answer = await postAs<Changed>(userId, here(), body)
    if (answer.kind !== 'ok') return 'failed'
    if (!answer.data.understood) return answer.data.why
    turn.current += 1
    const data = answer.data.home
    if (!take(await onlyTheirs(userId, at, async () => ({ kind: 'ok', data }), { onScreen: true }))) return 'failed'
    changed.current = true
    setDone({ told: answer.data.told, before: answer.data.before, undoable: !('undo' in body) })
    return 'done'
  }, [userId, at, take])

  const page = useMemo((): PageTools => ({
    get: (path) => getAs(userId, path),
    post: (path, body) => postAs(userId, path, body),
    reload: async () => {
      const mine = ++turn.current
      const heard = await onlyTheirs(userId, at, () => getAs<Home>(userId, here()), { onScreen: true })
      // Something newer is on the page by now.
      return mine === turn.current ? take(heard) : heard.kind !== 'failed'
    },
  }), [userId, at, take])

  // A page that stands open hears that their work changed when they come back to it; asked at most once a minute.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') revalidateHomeRoute()
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])

  const undo = async () => {
    if (!done || undoing) return
    setUndoing(true)
    if ((await ask({ undo: done.before })) === 'failed') setDone({ ...done, told: 'That could not be undone just now. Please try again.' })
    setUndoing(false)
  }

  const { plan, words, organisation, choices } = home
  const titleOf = (id: string) => choices.find((choice) => choice.id === id)?.title ?? ''
  const hello = greeting(new Date().getHours())
  const lead = plan.blocks.length === 1 && plan.blocks[0].id === 'next_step' ? home.figures.next_step : undefined
  // One step and nothing else: the page is that sentence.
  const only = lead && !('for' in lead) ? lead : null
  // Before the first programme there is nothing to arrange.
  const canChange = only?.kind !== 'programme' || plan.text === 'large'
  const change = canChange && (
    <button
      ref={opener}
      type="button"
      className="inline-flex min-h-11 items-center gap-2 text-base text-gray-600 hover:text-gray-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-600 cursor-pointer"
      onClick={() => { setDone(null); changed.current = false; setOpen(true) }}
    >
      <SlidersHorizontal aria-hidden="true" className="h-4 w-4" />
      Change this page
    </button>
  )

  return (
    <div className="flex min-h-screen flex-col bg-gray-50">
      {only ? (
        <main className="mx-auto flex w-full max-w-7xl flex-1 flex-col px-4 py-8 sm:px-6 sm:py-10 lg:px-8" style={plan.text === 'large' ? { zoom: 1.15 } : undefined}>
          <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
            <div className="min-w-0 break-words text-lg">
              <h1 className="font-medium text-gray-900">{name ? `${hello}, ${name}` : hello}</h1>
              {organisation && <p className="text-gray-600">{organisation.name}</p>}
            </div>
            {beside}
            {change}
          </div>
          <div className="my-auto py-12"><OnlyStep step={only} words={words} /></div>
        </main>
      ) : (
      <main className="mx-auto w-full max-w-7xl px-4 pb-16 pt-8 sm:px-6 sm:pt-10 lg:px-8" style={plan.text === 'large' ? { zoom: 1.15 } : undefined}>
        {organisation && <p className="mb-2 break-words text-lg text-gray-600">{organisation.name}</p>}
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
          {name ? (
            <div className="min-w-0 break-words"><Title as="h1" size="text-4xl sm:text-5xl" words={name.split(' ').length}>{`${hello}, ${name}`}</Title></div>
          ) : (
            <h1 className="text-4xl font-medium tracking-tight text-gray-900 sm:text-5xl">{hello}</h1>
          )}
          {beside}
          {change}
        </div>

        <div className="mt-8 grid grid-cols-1 gap-x-6 gap-y-10 md:grid-cols-2">
          {plan.blocks.map(({ id, size }) => {
            const figures = home.figures[id as HomeBlock]
            const View = viewOf(id as HomeBlock)
            return (
              <div key={id} className={`min-w-0 ${size === 'full' ? 'md:col-span-2' : ''}`}>
                {figures ? (
                  <View figures={figures} title={titleOf(id)} words={words} page={page} />
                ) : (
                  <Missing title={titleOf(id)} again={page.reload} />
                )}
              </div>
            )
          })}
        </div>

      </main>
      )}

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
            {done.undoable && <button type="button" disabled={undoing} className={plainLink} onClick={undo}>{undoing ? 'Undoing...' : 'Undo'}</button>}
            <button type="button" className="min-h-11 text-base text-gray-600 hover:text-gray-900 cursor-pointer" onClick={() => setDone(null)}>Close</button>
          </div>
        )}
      </div>
    </div>
  )
}

function Missing({ title, again }: { title: string; again: () => Promise<boolean> }) {
  const [busy, setBusy] = useState(false)
  return (
    <div role="alert" className="rounded-xl border border-gray-200 bg-white px-5 py-6 text-base text-gray-600 sm:px-8">
      {title ? `“${title}” could not be loaded.` : 'We could not work out your next step.'}{' '}
      <button
        type="button"
        disabled={busy}
        className={`${plainLink} min-h-12`}
        onClick={async () => {
          setBusy(true)
          await again()
          setBusy(false)
        }}
      >
        {busy ? 'Trying...' : 'Try again'}
      </button>
    </div>
  )
}
