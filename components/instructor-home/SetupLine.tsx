'use client'
import { useSyncExternalStore } from 'react'
import Link from 'next/link'
import { Icon } from '@/components/shell/icons'
import shell from '@/components/shell/shell.module.css'
import type { SetupStep } from '@/lib/instructor-home/types'
import css from './home.module.css'

/** The same key the old checklist used, so a checklist put away stays away. */
const HIDDEN_KEY = 'sabitek-onboarding-dismissed-instructor'
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}
const isHidden = () => {
  try {
    return localStorage.getItem(HIDDEN_KEY) === '1'
  } catch {
    return false
  }
}
const hide = () => {
  try {
    localStorage.setItem(HIDDEN_KEY, '1')
  } catch {
    // Private browsing: it comes back on the next visit.
  }
  listeners.forEach((listener) => listener())
}

/** Getting started, as one line that opens. Gone once everything is done. */
export default function SetupLine({ steps }: { steps: SetupStep[] }) {
  const hidden = useSyncExternalStore(subscribe, isHidden, () => true)
  const done = steps.filter((step) => step.done).length
  if (hidden || done === steps.length) return null

  return (
    <details className={css.setup}>
      <summary>
        Setting up: {done} of {steps.length} done
        <Icon name="down" />
      </summary>
      <ul>
        {steps.map((step) => (
          <li key={step.key}>
            {step.done ? (
              <span className={shell.quiet}>
                <Icon name="tick" /> {step.label}
                <span className={shell.srOnly}>, done</span>
              </span>
            ) : (
              <>
                <Link className={css.inlineLink} href={step.href}>
                  {step.label}
                </Link>
                <span className={shell.quiet}>{step.description}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      <button type="button" className={shell.textButton} onClick={hide}>
        Hide this list
      </button>
    </details>
  )
}
