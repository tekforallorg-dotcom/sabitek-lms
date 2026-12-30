'use client'
import { useEffect, useState } from 'react'
import SabiLoader from '@/components/ui/SabiLoader'
import css from './shell.module.css'

/**
 * A page waiting for its data. The heading is there at once; the robots appear
 * only when the wait passes 350 ms. The guard and the page behind it can wait
 * one after the other: they share one clock, so the person sees one wait.
 */
const PATIENCE_MS = 350
let waitingSince = 0
let lastSeen = 0

/** The robots, after a moment's patience. */
export function Wait({ text }: { text: string }) {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    const now = Date.now()
    if (now - lastSeen > 150) waitingSince = now
    const timer = setTimeout(() => setSlow(true), Math.max(0, waitingSince + PATIENCE_MS - now))
    return () => {
      clearTimeout(timer)
      lastSeen = Date.now()
    }
  }, [])

  return <div className={css.wait}>{slow && <SabiLoader text={text} />}</div>
}

export default function PageWait({ title, text }: { title: string; text: string }) {
  return (
    <div className={css.page}>
      <h1 className={css.h1}>{title}</h1>
      <Wait text={text} />
    </div>
  )
}
