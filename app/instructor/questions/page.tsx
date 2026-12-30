import { Suspense } from 'react'
import Questions from '@/components/instructor/Questions'
import { SabiPageLoader } from '@/components/ui/SabiLoader'

export default function QuestionsPage() {
  return (
    <Suspense fallback={<SabiPageLoader text="Opening questions..." />}>
      <Questions />
    </Suspense>
  )
}
