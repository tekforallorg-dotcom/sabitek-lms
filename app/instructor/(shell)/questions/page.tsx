import { Suspense } from 'react'
import type { Metadata } from 'next'
import Questions from '@/components/instructor-home/Questions'
import GuardWait from '@/components/shell/GuardWait'

export const metadata: Metadata = { title: 'Questions · Sabitek' }

export default function InstructorQuestionsPage() {
  return (
    <Suspense fallback={<GuardWait />}>
      <Questions />
    </Suspense>
  )
}
