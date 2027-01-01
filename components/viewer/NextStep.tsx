'use client'
import Link from 'next/link'
import { useEffect, useRef, type ReactNode } from 'react'
import { card, inside, quietLink, wideButton } from './parts'
import type { Step } from './steps'

export const sentenceClass = 'text-balance break-words text-2xl font-medium leading-tight tracking-tight text-gray-900 focus:outline-none sm:text-3xl'

/**
 * Right after the lesson: one sentence and one button, or the quiz itself. What
 * comes up after a press in here is gone to and read out; what comes up by itself,
 * or while a video starts, is not.
 */
export function NextPanel({ stage, children }: { stage: string; children: ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const pressed = useRef(false)
  const was = useRef(stage)
  useEffect(() => {
    const before = was.current
    was.current = stage
    if (before === stage) return
    if (pressed.current && before !== 'play' && before !== 'open') box.current?.querySelector('h2')?.focus()
    pressed.current = false
  }, [stage])
  return (
    <section ref={box} aria-label="What to do next" onClickCapture={() => { pressed.current = true }} className={`${card} mt-6`}>
      {children}
    </section>
  )
}

interface ActionsProps {
  step: Step
  /** A line under the sentence. */
  support?: string
  busy?: boolean
  onAct: () => void
  certificateHref: string
  /** Quiet links: what else can be done here. */
  children?: ReactNode
}

export function StepActions({ step, support, busy, onAct, certificateHref, children }: ActionsProps) {
  return (
    <>
      {support && <p className="mt-3 text-pretty break-words text-lg text-gray-600">{support}</p>}
      <div className="mt-6 flex flex-wrap items-center gap-x-6 gap-y-2">
        {step.act === 'certificate' ? (
          // Not fetched ahead: nothing competes with the lesson for a slow line.
          <Link href={certificateHref} prefetch={false} className={wideButton}>{step.button}</Link>
        ) : (
          <button type="button" onClick={onAct} disabled={busy} className={wideButton}>{busy ? 'Saving...' : step.button}</button>
        )}
        {children}
      </div>
    </>
  )
}

export function NextStep({ facts, ...actions }: Omit<ActionsProps, 'support'> & { /** What a quiz asks for, in a line. */ facts?: string }) {
  return (
    <div className={inside}>
      <h2 tabIndex={-1} className={`${sentenceClass} scroll-mt-24`}>{actions.step.sentence}</h2>
      <StepActions {...actions} support={facts ?? actions.step.support} />
    </div>
  )
}

export const Quiet = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
  <button type="button" onClick={onClick} className={quietLink}>{children}</button>
)
