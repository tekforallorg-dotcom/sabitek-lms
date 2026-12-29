import type { Metadata } from 'next'
import CourseList from '@/components/instructor-home/CourseList'

export const metadata: Metadata = { title: 'Courses · Sabitek' }

export default function InstructorCoursesPage() {
  return <CourseList />
}
