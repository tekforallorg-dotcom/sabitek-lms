import type { BlockManifest, Role, Screen } from '@/adaptive/contract/types'

/**
 * Every block there is. A page is made of these and of nothing else.
 *
 * To add one: a line here, a view in blocks/<id>/view.tsx and its figures in
 * blocks/<id>/data.server.ts. The rules, the AI's instructions and the tests
 * read this list, so there is no second place to remember.
 */
const RUNNERS = ['institution_admin', 'program_manager', 'facilitator'] as const
const MANAGERS = ['institution_admin', 'program_manager'] as const
const EVERYBODY = ['learner', 'institution_admin', 'program_manager', 'facilitator', 'instructor', 'viewer', 'platform_admin'] as const

export const CATALOGUE = [
  // ── Home ──
  { id: 'next_step', title: 'The next thing to do', says: 'The one thing that needs you now', screen: 'home', zone: 'lead', sizes: ['full'], roles: EVERYBODY, order: 0, called: ['next step', 'what needs me'] },
  { id: 'todays_lesson', title: "Today's {lesson}", says: "Today's lesson, and who has opened and finished it", screen: 'home', zone: 'main', sizes: ['full'], roles: ['facilitator'], needs: 'runCohorts', order: 10, called: ["today's lesson", 'today', 'lesson'] },
  { id: 'my_courses', title: 'Your {courses}', says: 'Your courses and how far you are', screen: 'home', zone: 'main', sizes: ['full', 'half'], roles: ['learner', 'instructor'], order: 20, called: ['courses', 'my courses', 'classes i take', 'subjects', 'trainings', 'what i am learning'] },
  // A learner's blocks with nothing in them are not on the page, and a new answer takes the place of the week: see reading.server.ts.
  { id: 'this_week', title: 'This week', says: 'The days you learned this week', screen: 'home', zone: 'side', sizes: ['half'], roles: ['learner'], order: 30, called: ['week', 'streak', 'days', 'my days'] },
  { id: 'latest_reply', title: 'Newest answer', says: 'The newest answer to a question you asked', screen: 'home', zone: 'side', sizes: ['half'], roles: ['learner'], order: 25, called: ['answers', 'replies', 'my questions'] },
  { id: 'newest_certificate', title: 'Newest certificate', says: 'Your newest certificate', screen: 'home', zone: 'side', sizes: ['half'], roles: ['learner'], order: 50, called: ['certificate', 'certificates', 'award', 'awards'] },
  { id: 'my_cohorts', title: 'Your {cohorts}', says: 'Your {cohorts}, and how many {learners} finished a {lesson} in the last seven days', screen: 'home', zone: 'main', sizes: ['full'], roles: RUNNERS, needs: 'runCohorts', order: 15, called: ['groups'] },
  { id: 'waiting_requests', title: 'Waiting to join', says: 'People waiting to join', screen: 'home', zone: 'main', sizes: ['half', 'full'], roles: RUNNERS, needs: 'runCohorts', order: 50, called: ['requests', 'approvals', 'waiting', 'people waiting', 'join requests', 'new people', 'applicants', 'pending'] },
  { id: 'class_access', title: 'Sign-in names', says: '{Learners} who sign in without an email: new passwords and slips to print', screen: 'home', zone: 'main', sizes: ['half', 'full'], roles: RUNNERS, needs: 'resetClassLogins', order: 48, called: ['sign in names', 'sign in', 'signins', 'logins', 'passwords', 'password', 'slips', 'usernames', 'class logins'] },
  { id: 'need_help', title: 'Who needs help', says: '{Learners} who are stuck, and where', screen: 'home', zone: 'main', sizes: ['full', 'half'], roles: ['instructor', 'facilitator'], order: 18, called: ['who needs help', 'need help', 'help', 'stuck', 'behind', 'struggling', 'slow ones', 'not learning'] },
  { id: 'questions', title: 'Questions for you', says: 'Questions waiting for your answer', screen: 'home', zone: 'main', sizes: ['full', 'half'], roles: ['instructor'], order: 28, called: ['questions', 'inbox', 'messages'] },
  { id: 'programme_dates', title: 'Your {programs}', says: 'Each {program}, its dates and what is missing', screen: 'home', zone: 'main', sizes: ['half', 'full'], roles: MANAGERS, needs: 'seePrograms', order: 35, called: ['dates', 'deadlines', 'calendar', 'schedule', 'timetable'] },
  { id: 'team', title: 'Your team', says: 'Your staff, and who has not accepted yet', screen: 'home', zone: 'side', sizes: ['half'], roles: ['institution_admin'], needs: 'manageTeam', order: 45, called: ['team', 'staff', 'colleagues', 'workers', 'my people'] },
  { id: 'results', title: 'This week', says: 'How many {learners} finished a {lesson} in the last seven days', screen: 'home', zone: 'main', sizes: ['half', 'full'], roles: [...MANAGERS, 'viewer'], needs: 'seeReports', order: 30, called: ['results', 'numbers', 'figures', 'progress', 'performance', 'how we are doing', 'statistics', 'stats'] },
  { id: 'applications', title: 'New organisations', says: 'Organisations waiting for a decision', screen: 'home', zone: 'main', sizes: ['full'], roles: ['platform_admin'], order: 15, called: ['applications', 'requests', 'new organisations'] },
  { id: 'ai_spend', title: 'AI cost', says: 'What the AI cost this week', screen: 'home', zone: 'side', sizes: ['half'], roles: ['platform_admin'], order: 30, called: ['ai cost', 'ai spend', 'spending', 'cost'] },
  // ── Report ──
  { id: 'learning_map', title: 'Learning map', says: 'How many {learners} finished a lesson, {cohort} by {cohort} and week by week', screen: 'report', zone: 'lead', sizes: ['full'], roles: [...MANAGERS, 'viewer'], needs: 'seeReports', order: 0, called: ['map', 'learning map'] },
  { id: 'lesson_wall', title: '{Lesson} by {lesson}', says: 'How far your {learners} got, lesson by lesson', screen: 'report', zone: 'lead', sizes: ['full'], roles: ['instructor'], order: 0, called: ['wall', 'lessons'] },
  { id: 'organisations_river', title: 'All organisations', says: 'Learning across all organisations, week by week', screen: 'report', zone: 'lead', sizes: ['full'], roles: ['platform_admin'], order: 0, called: ['river', 'all organisations'] },
  { id: 'completion', title: 'Finished', says: 'How many places are complete', screen: 'report', zone: 'main', sizes: ['half', 'full'], roles: [...MANAGERS, 'viewer'], needs: 'seeReports', order: 10, called: ['completion', 'finished', 'complete'] },
  { id: 'four_weeks', title: 'Last four weeks', says: 'The last four weeks', screen: 'report', zone: 'main', sizes: ['half', 'full'], roles: [...MANAGERS, 'viewer', 'platform_admin', 'instructor'], order: 20, called: ['trend', 'growth', 'four weeks', 'weeks'] },
  { id: 'busiest_day', title: 'Busiest day', says: 'The day most people learned', screen: 'report', zone: 'main', sizes: ['half', 'full'], roles: [...MANAGERS, 'viewer'], needs: 'seeReports', order: 30, called: ['busiest day', 'days', 'calendar'] },
  { id: 'hardest_questions', title: 'Hardest questions', says: 'The quiz questions most {learners} got wrong', screen: 'report', zone: 'main', sizes: ['half', 'full'], roles: ['instructor'], order: 12, called: ['hard questions', 'hardest questions', 'wrong answers', 'mistakes'] },
  { id: 'second_chances', title: 'Second tries', says: 'How many passed after trying again', screen: 'report', zone: 'main', sizes: ['half'], roles: ['instructor'], order: 14, called: ['retries', 'second try', 'passed', 'pass rate'] },
  { id: 'feature_costs', title: 'Where the AI money went', says: 'Which features the AI money went to', screen: 'report', zone: 'main', sizes: ['half', 'full'], roles: ['platform_admin'], order: 15, called: ['ai cost', 'ai spend', 'cost', 'spending'] },
  { id: 'ask_report', title: 'Ask this report', says: 'Questions you can ask this report', screen: 'report', zone: 'main', sizes: ['full'], roles: [...MANAGERS, 'viewer', 'instructor', 'platform_admin'], order: 40, called: ['ask', 'ask this report'] },
] as const satisfies readonly BlockManifest[]

export type BlockId = (typeof CATALOGUE)[number]['id']

const byId = new Map<string, BlockManifest>(CATALOGUE.map((block) => [block.id, block]))
export const blockCalled = (id: string): BlockManifest | undefined => byId.get(id)

/** The blocks this role can have on this screen at all. */
export function blocksFor(screen: Screen, role: Role): BlockManifest[] {
  return (CATALOGUE as readonly BlockManifest[])
    .filter((block) => block.screen === screen && block.roles.includes(role))
    .sort((a, b) => a.order - b.order)
}
