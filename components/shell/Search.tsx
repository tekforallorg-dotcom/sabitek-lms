'use client'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { searchHome, type SearchResult } from '@/lib/instructor-home/search'
import { Icon } from './icons'
import css from './shell.module.css'

const PROMPT = 'Search courses, learners and lessons'

/**
 * The search field and its results. In the top bar the results hang under the
 * field; on a phone the same component fills a layer (`inLayer`).
 */
export default function Search({ inLayer = false, onDone }: { inLayer?: boolean; onDone?: () => void }) {
  const router = useRouter()
  const { courses, selected } = useHome()
  const [query, setQuery] = useState('')
  const [open, setOpen] = useState(inLayer)
  const [active, setActive] = useState(-1)
  const listId = useId()
  const input = useRef<HTMLInputElement>(null)
  const box = useRef<HTMLDivElement>(null)

  const groups = useMemo(() => (open ? searchHome(courses, selected, query) : []), [open, courses, selected, query])
  const flat = groups.flatMap((group) => group.results)

  useEffect(() => {
    if (inLayer) return
    const shortcut = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.altKey) return
      // Hidden on a phone, where the shell opens the layer instead.
      if (!input.current?.offsetParent) return
      event.preventDefault()
      input.current.focus()
      input.current.select()
    }
    document.addEventListener('keydown', shortcut)
    return () => document.removeEventListener('keydown', shortcut)
  }, [inLayer])

  useEffect(() => {
    if (!open || inLayer) return
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [open, inLayer])

  const go = (result: SearchResult) => {
    if (result.course) homeStore.choose(result.course)
    setQuery('')
    setActive(-1)
    setOpen(inLayer)
    onDone?.()
    router.push(result.href)
  }

  const move = (to: number) => {
    setActive(to)
    document.getElementById(`${listId}-${flat[to]?.id}`)?.scrollIntoView({ block: 'nearest' })
  }

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (!open) return setOpen(true)
      if (flat.length === 0) return
      const step = event.key === 'ArrowDown' ? 1 : -1
      move(active < 0 ? (step > 0 ? 0 : flat.length - 1) : (active + step + flat.length) % flat.length)
    } else if (event.key === 'Enter' && open) {
      const chosen = flat[active] ?? (query.trim() ? flat[0] : undefined)
      if (!chosen) return
      event.preventDefault()
      go(chosen)
    } else if (event.key === 'Escape' && open && !inLayer) {
      event.preventDefault()
      setOpen(false)
    }
  }

  const results = open && (
    <div className={inLayer ? css.layerResults : `${css.popover} ${css.results}`}>
      <div id={listId} role="listbox" aria-label="Search results">
        {groups.map((group) => (
          <div key={group.title} role="group" aria-label={group.title}>
            <p className={css.resultsTitle} aria-hidden="true">
              {group.title}
            </p>
            {group.results.map((result) => {
              const current = flat[active]?.id === result.id
              return (
                <div
                  key={result.id}
                  id={`${listId}-${result.id}`}
                  role="option"
                  aria-selected={current}
                  className={css.result}
                  // Keep the focus in the field while pressing.
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => go(result)}
                >
                  <span>{result.label}</span>
                  {result.note && <span className={css.quiet}>{result.note}</span>}
                </div>
              )
            })}
          </div>
        ))}
      </div>
      <p className={flat.length === 0 ? css.popoverNote : css.srOnly} role="status">
        {flat.length === 0 ? `Nothing here matches “${query.trim()}”.` : `${flat.length} results`}
      </p>
    </div>
  )

  return (
    <div className={inLayer ? css.searchLayer : css.search} ref={box} role="search">
      <div className={css.searchField}>
        <Icon name="search" />
        <input
          ref={input}
          type="text"
          role="combobox"
          aria-label={PROMPT}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={active >= 0 && flat[active] ? `${listId}-${flat[active].id}` : undefined}
          placeholder={PROMPT}
          autoComplete="off"
          spellCheck={false}
          enterKeyHint="go"
          value={query}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(-1)
            setOpen(true)
          }}
          onKeyDown={onKeyDown}
        />
        {!inLayer && !query && <kbd aria-hidden="true">Ctrl K</kbd>}
      </div>
      {results}
    </div>
  )
}
