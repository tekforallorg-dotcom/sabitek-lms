'use client'
import { useParams } from 'next/navigation'
import Results from '@/components/instructor/Results'

export default function CourseResultsPage() {
  const { slug } = useParams<{ slug: string }>()
  return <Results slug={slug} />
}
