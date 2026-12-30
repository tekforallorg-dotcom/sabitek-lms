'use client'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import PageFailed from '@/components/shell/PageFailed'
import PageWait from '@/components/shell/PageWait'
import { Icon } from '@/components/shell/icons'
import shell from '@/components/shell/shell.module.css'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { courseName } from '@/lib/instructor-home/search'
import { homeSentence, type HomeSentence } from '@/lib/instructor-home/sentence'
import { sortByName, sortByProgress, surveyCourse, type RegisterFilter } from '@/lib/instructor-home/states'
import type { HomeCourse, HomeSelected, SetupStep } from '@/lib/instructor-home/types'
import ClassShape from './ClassShape'
import Detail from './Detail'
import type { Window } from './LessonWindow'
import Picker from './Picker'
import RecentChanges from './RecentChanges'
import Register from './Register'
import SetupLine from './SetupLine'
import { measure } from './measure'
import { useWidth } from './useWidth'
import css from './home.module.css'

export default function Home() {
  const { courses, setup, selected, opening, status } = useHome()

  // Coming back to the page: what we had is on screen, a fresh copy follows.
  useEffect(() => {
    homeStore.need('register')
  }, [])

  if (status === 'denied') return <PageFailed denied onRetry={() => homeStore.reload('register')} />
  if (status === 'failed' && !selected) {
    return <PageFailed sentence="We couldn’t open your register." onRetry={() => homeStore.reload('register')} />
  }
  if (!selected && (status !== 'ready' || opening)) {
    const title = courses?.find((course) => course.id === opening)?.title
    return (
      <PageWait
        key={opening}
        title={title ?? 'Course register'}
        text={title ? 'Opening this course' : 'Opening your register'}
      />
    )
  }
  // A new course starts with nothing filtered and nothing open.
  return (
    <Course
      key={selected?.course.id ?? 'none'}
      courses={courses ?? []}
      setup={setup}
      selected={selected}
      stale={status === 'failed'}
    />
  )
}

/** What the instructor has asked the register to show. */
export interface View {
  lesson: number
  filter: RegisterFilter
  query: string
  page: number
}

function Course({
  courses,
  setup,
  selected,
  stale,
}: {
  courses: HomeCourse[]
  setup: SetupStep[] | null
  selected: HomeSelected | null
  stale: boolean
}) {
  const sentence = homeSentence(selected)
  const heading = useRef<HTMLHeadingElement>(null)
  // Until the instructor chooses something, the page follows the sentence.
  const [chosen, setChosen] = useState<Partial<View>>({})
  const view: View = { lesson: sentence.lesson, filter: 'all', query: '', page: 0, ...chosen }

  const showRegister = () => {
    // Move the page only when the register is out of sight. On a laptop the
    // shape and the filtered names stay on screen together.
    const top = heading.current?.getBoundingClientRect().top ?? 0
    if (top > window.innerHeight * 0.7 || top < 0) heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }

  return (
    <div className={css.withDetail}>
      <div className={`${shell.page} ${css.home}`}>
        {/* "Finish writing Basic science" already names an only course. */}
        {selected && !(courses.length < 2 && sentence.sentence.includes(selected.course.title)) && (
          <CoursePicker courses={courses} course={selected.course} />
        )}
        <div className={css.opener}>
          <div>
            <h1 className={shell.h1}>{sentence.sentence}</h1>
            <p className={shell.support}>{sentence.support}</p>
          </div>
          <MainAction
            sentence={sentence}
            course={selected?.course}
            onFilter={({ lesson, filter }) => {
              // The people the button names, and only them: an older search or
              // page would hide some.
              setChosen({ lesson, filter, query: '', page: 0 })
              showRegister()
            }}
          />
        </div>
        {stale && (
          <p className={css.stale} role="status">
            This is what was loaded earlier. We couldn’t get a fresh copy.{' '}
            <button type="button" className={shell.textButton} onClick={() => homeStore.reload('register')}>
              Try again
            </button>
          </p>
        )}

        {selected && selected.learners.length > 0 && selected.lessons.length > 0 && (
          <CourseView
            selected={selected}
            view={view}
            heading={heading}
            onView={(change) => setChosen((current) => ({ ...current, ...change }))}
          />
        )}
        {selected && selected.learners.length === 0 && selected.lessons.length > 0 && <Outline selected={selected} />}
        {selected && <RecentChanges selected={selected} />}
        {setup && <SetupLine steps={setup} />}
      </div>
      {selected && <DetailFromAddress selected={selected} />}
    </div>
  )
}

function CourseView({
  selected,
  view,
  heading,
  onView,
}: {
  selected: HomeSelected
  view: View
  heading: React.RefObject<HTMLHeadingElement | null>
  onView: (change: Partial<View>) => void
}) {
  const [box, width] = useWidth()
  const open = useOpenDetail()
  const params = useSearchParams()
  const { learners, lessons } = selected
  const { lesson, filter } = view

  const survey = useMemo(() => surveyCourse(learners, lessons.length), [learners, lessons])
  const byProgress = useMemo(() => sortByProgress(learners), [learners])
  const byName = useMemo(() => sortByName(learners), [learners])
  const size = useMemo(
    () =>
      measure(
        width,
        lessons.map((item) => item.module)
      ),
    [width, lessons]
  )

  // The window follows the lesson being looked at, until it is turned by hand.
  const [turned, setTurned] = useState<{ for: number; index: number } | null>(null)
  const { windows } = size
  const holding = Math.max(0, windows.findIndex(({ from, to }) => lesson >= from && lesson < to))
  const index = Math.min(turned?.for === lesson ? turned.index : holding, Math.max(0, windows.length - 1))
  const window: Window = {
    span: windows[index] ?? { from: 0, to: lessons.length },
    index,
    count: windows.length,
    onTurn: (to) => setTurned({ for: lesson, index: to }),
  }

  return (
    <div ref={box} className={css.courseView}>
      {width > 0 && (
        <>
          {/* One learner on one lesson is not a shape; the register row says it all. */}
          {learners.length * lessons.length > 1 && (
            <ClassShape
              selected={selected}
              rows={byProgress}
              survey={survey}
              size={size}
              width={width}
              window={window}
              lesson={lesson}
              filter={filter}
              onLesson={(i) => {
                // Nobody there: the column is marked, and everyone stays listed.
                const somebody = survey.retry[i] + survey.next[i] > 0
                const again = i === lesson && filter === 'waiting'
                onView({ lesson: i, filter: somebody && !again ? 'waiting' : 'all', page: 0 })
              }}
              onLearner={(id) => open({ learner: id })}
            />
          )}
          <Register
            selected={selected}
            rows={byName}
            survey={survey}
            size={size}
            window={window}
            view={view}
            openLearner={params.get('learner')}
            heading={heading}
            onView={onView}
            onLearner={(id) => open({ learner: id })}
            onResults={(i) => {
              onView({ lesson: i, page: 0 })
              open({ lesson: lessons[i].id })
            }}
          />
        </>
      )}
    </div>
  )
}

/** What was pressed to open the record: the focus goes back there when it closes. */
let opener: HTMLElement | null = null

/**
 * Opening a record puts it in the address, so the phone's Back button closes
 * it. The address is changed in the browser alone: nothing waits for a server.
 */
function useOpenDetail() {
  const pathname = usePathname()
  return (what: { learner: string } | { lesson: string }) => {
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    window.history.pushState(null, '', `${pathname}?${new URLSearchParams(what)}`)
  }
}

function DetailFromAddress({ selected }: { selected: HomeSelected }) {
  const params = useSearchParams()
  const pathname = usePathname()
  const wide = useWide()
  const learnerId = params.get('learner')
  const lessonId = params.get('lesson')
  const close = useCallback(() => {
    window.history.replaceState(null, '', pathname)
    opener?.focus({ preventScroll: true })
    opener = null
  }, [pathname])

  if (!learnerId && !lessonId) return null
  return <Detail selected={selected} learnerId={learnerId} lessonId={lessonId} overlay={!wide} onClose={close} />
}

/** Room for a record beside the register: the same width at which the margin menu appears. */
const WIDE = '(min-width: 1024px)'
const watchWidth = (changed: () => void) => {
  const query = window.matchMedia(WIDE)
  query.addEventListener('change', changed)
  return () => query.removeEventListener('change', changed)
}
const useWide = () =>
  useSyncExternalStore(
    watchWidth,
    () => window.matchMedia(WIDE).matches,
    () => true
  )

function CoursePicker({ courses, course }: { courses: HomeCourse[]; course: HomeCourse }) {
  if (courses.length < 2) return <p className={`${css.course} ${shell.strong}`}>{courseName(course, courses)}</p>
  return (
    <Picker
      className={css.course}
      label="Course"
      value={course.id}
      options={courses.map((item) => ({ value: item.id, text: courseName(item, courses) }))}
      onChange={homeStore.choose}
    />
  )
}

/** The one red button. It does what the sentence says. */
function MainAction({
  sentence,
  course,
  onFilter,
}: {
  sentence: HomeSentence
  course: HomeCourse | undefined
  onFilter: (next: { lesson: number; filter: RegisterFilter }) => void
}) {
  const { action, button } = sentence
  switch (action.kind) {
    case 'filter':
      return (
        <button
          type="button"
          className={shell.primary}
          onClick={() => onFilter({ lesson: action.lesson, filter: action.filter })}
        >
          {button}
        </button>
      )
    case 'questions':
      return (
        <Link className={shell.primary} href={`/instructor/questions?course=${course?.id}`}>
          {button}
        </Link>
      )
    case 'write':
      return (
        <Link className={shell.primary} href={`/instructor/courses/${course?.slug}`}>
          {button}
        </Link>
      )
    case 'create':
      return (
        <Link className={shell.primary} href="/instructor/courses/create">
          {button}
        </Link>
      )
    case 'share':
      return <CopyLink label={button} path={`/courses/${course?.slug}`} />
  }
}

function CopyLink({ label, path }: { label: string; path: string }) {
  const [result, setResult] = useState<'copied' | 'failed' | null>(null)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}${path}`)
      setResult('copied')
    } catch {
      setResult('failed')
    }
  }
  return (
    <div className={css.copy}>
      <button type="button" className={shell.primary} onClick={copy}>
        {label}
      </button>
      <p role="status">
        {result === 'copied' && (
          <span className={css.copied}>
            <Icon name="tick" /> Link copied
          </span>
        )}
        {result === 'failed' && (
          <span className={css.link}>
            {window.location.origin}
            {path}
          </span>
        )}
      </p>
    </div>
  )
}

/** Before anyone joins: the lessons in order. */
function Outline({ selected }: { selected: HomeSelected }) {
  const { lessons } = selected
  return (
    <section className={css.outline} aria-labelledby="outline-title">
      <h2 id="outline-title" className={shell.h2}>
        {lessons.length} {lessons.length === 1 ? 'lesson' : 'lessons'}
      </h2>
      <ol>
        {lessons.map((lesson, i) => (
          <li key={lesson.id}>
            {lesson.module !== (lessons[i - 1]?.module ?? null) && lesson.module && (
              <p className={css.moduleName}>{lesson.module}</p>
            )}
            <p className={css.outlineRow}>
              <span className={css.stepNumber}>{i + 1}.</span>
              <span>{lesson.title}</span>
              <span className={shell.quiet}>{lesson.passMark === null ? 'No quiz' : `Quiz, ${lesson.passMark}% to pass`}</span>
            </p>
          </li>
        ))}
      </ol>
    </section>
  )
}
