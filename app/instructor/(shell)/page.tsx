import { Suspense } from 'react'
import type { Metadata } from 'next'
import Home from '@/components/instructor-home/Home'
import GuardWait from '@/components/shell/GuardWait'

export const metadata: Metadata = { title: 'Home · Sabitek' }

export default function InstructorHomePage() {
  return (
    <Suspense fallback={<GuardWait />}>
      <Home />
    </Suspense>
  )
}
