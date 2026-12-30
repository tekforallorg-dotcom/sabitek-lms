import type { SetupStep } from '@/lib/instructor-home/types'

/**
 * The instructor's getting-started steps. One definition for the checklist
 * route and the instructor home page. Steps tick themselves off from real rows.
 */
export function instructorSteps(facts: {
  courses: number
  lessons: number
  quizzes: number
  published: number
  learners: number
}): SetupStep[] {
  return [
    {
      key: 'create_course',
      label: 'Create your first course',
      description: 'A title, a description and a cover',
      href: '/instructor/courses/create',
      done: facts.courses > 0,
    },
    {
      key: 'add_lessons',
      label: 'Add your lessons',
      description: 'Text, video or slides',
      href: '/instructor',
      done: facts.lessons > 0,
    },
    {
      key: 'add_quiz',
      label: 'Add a quiz',
      description: 'You can skip this. A quiz has to be passed before the next lesson opens',
      optional: true,
      href: '/instructor',
      done: facts.quizzes > 0,
    },
    {
      key: 'publish',
      label: 'Publish your course',
      description: 'Go live when you are ready',
      href: '/instructor',
      done: facts.published > 0,
    },
    {
      key: 'first_learner',
      label: 'Get your first learner',
      description: 'Invite them when your course is ready',
      href: '/instructor',
      done: facts.learners > 0,
    },
  ]
}
