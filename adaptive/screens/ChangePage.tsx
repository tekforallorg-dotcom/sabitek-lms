'use client'
import { useEffect, useRef, useState } from 'react'
import type { NewHome } from '@/adaptive/home'
import { LONGEST_WISH } from '@/adaptive/engine/understand'
import { say } from '@/adaptive/packs/words'
import { mainButton, plainLink, Title } from '@/adaptive/ui/parts'
import type { Ask } from './OrganisationHome'

const NOT_DONE = {
  cannot: 'That is not something this page can do. You can choose from the list below.',
  unclear: 'I am not sure what you mean. You can choose from the list below.',
  failed: 'Your page could not be changed just now. Please try again.',
}
const small = 'min-h-11 rounded-full border border-gray-200 bg-white px-4 text-base font-medium text-gray-900 hover:bg-gray-50 disabled:opacity-50 cursor-pointer'

/** In their own words, or from a list. Everything here can be undone. */
export default function ChangePage({ home, ask, onClose }: { home: NewHome; ask: (body: Ask) => Promise<'done' | 'cannot' | 'unclear' | 'failed'>; onClose: () => void }) {
  const box = useRef<HTMLDialogElement>(null)
  const [wish, setWish] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const { plan, choices, words, changed } = home

  useEffect(() => {
    const dialog = box.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  const send = async (body: Ask, stay = false) => {
    if (busy) return
    setBusy(true)
    setNote(null)
    const answer = await ask(body)
    setBusy(false)
    if (answer !== 'done') return setNote(NOT_DONE[answer])
    setWish('')
    if (stay) setNote('Done.')
    else onClose()
  }

  // As they stand on the page, then what is not on it.
  const order = plan.blocks.map(({ id }) => id as string)
  const list = [...choices].sort((a, b) => (order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99))
  const firstShown = list[0]?.shown ? list[0].id : null
  const large = plan.text === 'large'

  return (
    <dialog
      ref={box}
      aria-labelledby="change-page"
      onCancel={onClose}
      onClick={(event) => event.target === box.current && onClose()}
      className="m-auto max-h-[90vh] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto rounded-xl border border-gray-200 bg-white p-0 backdrop:bg-black/50"
    >
      <div className="px-5 py-6 sm:px-8 sm:py-8">
        <div className="mb-6 flex items-baseline justify-between gap-6">
          <Title id="change-page">Change this page</Title>
          <button type="button" className={plainLink} onClick={onClose}>Close</button>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (wish.trim()) send({ wish: wish.trim() })
          }}
        >
          <label htmlFor="wish" className="mb-2 block text-base font-medium text-gray-900">Say what you want</label>
          <div className="flex flex-col gap-3 sm:flex-row">
            <input
              id="wish"
              value={wish}
              maxLength={LONGEST_WISH}
              autoComplete="off"
              onChange={(event) => setWish(event.target.value)}
              placeholder={say('Put my {programs} first', words)}
              className="min-h-12 w-full rounded-xl border border-gray-300 bg-white px-4 text-base text-gray-900 placeholder:text-gray-500 focus:border-red-600 focus:outline-none focus:ring-1 focus:ring-red-600"
            />
            <button type="submit" disabled={busy || !wish.trim()} className={`${mainButton} shrink-0 whitespace-nowrap`}>{busy ? 'Changing...' : 'Change it'}</button>
          </div>
          <p className="mt-2 text-sm text-gray-600">Please do not type anybody&apos;s name here.</p>
        </form>
        <p role="status" className="mt-3 text-base text-gray-900 empty:hidden">{note}</p>

        <h3 className="mb-2 mt-8 text-lg font-medium text-gray-900">Or choose</h3>
        <ul className="divide-y divide-gray-200 border-y border-gray-200">
          {list.map(({ id, title, says, shown }) => (
            <li key={id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 py-4">
              <div className="min-w-0 flex-1 basis-56">
                <p className="text-base font-medium text-gray-900">{title}</p>
                <p className="text-base text-gray-600">{says}</p>
              </div>
              <div className="flex gap-2">
                {id !== firstShown && (
                  <button type="button" disabled={busy} className={small} onClick={() => send({ changes: [{ do: 'first', block: id }] }, true)}>
                    Put first<span className="sr-only">: {title}</span>
                  </button>
                )}
                <button type="button" disabled={busy} className={small} onClick={() => send({ changes: [{ do: shown ? 'hide' : 'show', block: id }] }, true)}>
                  {shown ? 'Hide' : 'Show'}<span className="sr-only">: {title}</span>
                </button>
              </div>
            </li>
          ))}
        </ul>
        <div className="mt-6 flex flex-wrap gap-3">
          <button type="button" disabled={busy} className={small} onClick={() => send({ changes: [{ do: 'text', to: large ? 'normal' : 'large' }] }, true)}>{large ? 'Normal text' : 'Bigger text'}</button>
          <button type="button" disabled={busy} className={small} onClick={() => send({ changes: [{ do: 'less' }] }, true)}>Show less</button>
          {changed && <button type="button" disabled={busy} className={small} onClick={() => send({ changes: [{ do: 'reset' }] }, true)}>As it was at the start</button>}
        </div>
      </div>
    </dialog>
  )
}
