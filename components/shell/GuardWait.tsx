'use client'
import { usePathname } from 'next/navigation'
import PageWait from './PageWait'

const PAGES: Record<string, { title: string; text: string }> = {
  '/instructor': { title: 'Course register', text: 'Opening your register' },
  '/instructor/courses': { title: 'Courses', text: 'Opening your courses' },
  '/instructor/questions': { title: 'Questions', text: 'Opening questions' },
}

/** While the role is being checked: the page's own heading, already in place. */
export default function GuardWait() {
  const pathname = usePathname()
  return <PageWait {...(PAGES[pathname] ?? { title: 'Opening', text: 'Opening' })} />
}
