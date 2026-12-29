'use client'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { usePathname, useSearchParams } from 'next/navigation'
import PageFailed from '@/components/shell/PageFailed'
import PageWait from '@/components/shell/PageWait'
import { Icon } from '@/components/shell/icons'
import shell from '@/components/shell/shell.module.css'
import { homeStore, useHome } from '@/lib/instructor-home/client'
import { courseNote } from '@/lib/instructor-home/search'
import { homeSentence, type HomeSentence } from '@/lib/instructor-home/sentence'
import { sortByName, sortByProgress, surveyClass, type RegisterFilter } from '@/lib/instructor-home/states'
import type { HomeCourse, HomeSelected, InstructorHome } from '@/lib/instructor-home/types'
import ClassShape from './ClassShape'
import Detail from './Detail'
import RecentChanges from './RecentChanges'
import Register from './Register'
import SetupLine from './SetupLine'
import { measure } from './measure'
import { useWidth } from './useWidth'
import css from './home.module.css'

export default function Home() {
  const { home, opening, status } = useHome()

  // Coming back to the page: what we had is on screen, a fresh copy follows.
  useEffect(() => {
    homeStore.refresh()
  }, [])

  if (status === 'failed' && (!home || opening)) {
    return <PageFailed sentence="We couldn’t open your class register." onRetry={homeStore.reload} />
  }
  if (!home || opening) {
    const title = home?.courses.find((course) => course.id === opening)?.title
    return <PageWait key={opening} title={title ?? 'Class register'} text={title ? 'Opening this course' : 'Opening your register'} />
  }
  // A new course starts with nothing filtered and nothing open.
  return <Course key={home.selected?.course.id ?? 'none'} home={home} stale={status === 'failed'} />
}

function Course({ home, stale }: { home: InstructorHome; stale: boolean }) {
  const { selected } = home
  const sentence = homeSentence(home)
  const heading = useRef<HTMLHeadingElement>(null)
  // Null until the instructor chooses: then the page follows the sentence.
  const [choice, setChoice] = useState<{ lesson: number; filter: RegisterFilter } | null>(null)
  const lesson = choice?.lesson ?? sentence.lesson
  const filter = choice?.filter ?? 'all'

  const showRegister = () => {
    // Move the page only when the register is out of sight. On a laptop the
    // class shape and the filtered names stay on screen together.
    const top = heading.current?.getBoundingClientRect().top ?? 0
    if (top > window.innerHeight * 0.7 || top < 0) heading.current?.scrollIntoView({ block: 'start' })
    heading.current?.focus({ preventScroll: true })
  }

  return (
    <div className={css.withDetail}>
      <div className={`${shell.page} ${css.home}`}>
        {/* "Finish writing Basic science" already names an only course. */}
        {selected && !(home.courses.length < 2 && sentence.action.kind === 'write') && (
          <CoursePicker courses={home.courses} course={selected.course} />
        )}
        <div className={css.opener}>
          <div>
            <h1 className={shell.h1}>{sentence.sentence}</h1>
            <p className={shell.support}>{sentence.support}</p>
          </div>
          <MainAction
            sentence={sentence}
            course={selected?.course}
            onFilter={(next) => {
              setChoice(next)
              showRegister()
            }}
          />
        </div>
        {stale && (
          <p className={css.stale} role="status">
            This is what was loaded earlier. We couldn’t get a fresh copy.{' '}
            <button type="button" className={shell.textButton} onClick={homeStore.reload}>
              Try again
            </button>
          </p>
        )}

        {selected && selected.learners.length > 0 && selected.lessons.length > 0 && (
          <ClassView
            selected={selected}
            lesson={lesson}
            filter={filter}
            heading={heading}
            onChoose={(next) => setChoice(next)}
          />
        )}
        {selected && selected.learners.length === 0 && selected.lessons.length > 0 && <Outline selected={selected} />}
        {selected && <RecentChanges selected={selected} />}
        <SetupLine steps={home.setup} />
      </div>
      {selected && <DetailFromAddress selected={selected} />}
    </div>
  )
}

function ClassView({
  selected,
  lesson,
  filter,
  heading,
  onChoose,
}: {
  selected: HomeSelected
  lesson: number
  filter: RegisterFilter
  heading: React.RefObject<HTMLHeadingElement | null>
  onChoose: (next: { lesson: number; filter: RegisterFilter }) => void
}) {
  const [box, width] = useWidth()
  const open = useOpenDetail()
  const params = useSearchParams()
  const { learners, lessons } = selected

  const survey = useMemo(() => surveyClass(learners, lessons.length), [learners, lessons])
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

  return (
    <div ref={box} className={css.classView}>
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
              lesson={lesson}
              filter={filter}
              onLesson={(i) => onChoose({ lesson: i, filter: i === lesson && filter === 'waiting' ? 'all' : 'waiting' })}
              onLearner={(id) => open({ learner: id })}
            />
          )}
          {size.narrow && lesson >= 0 && (
            <button
              type="button"
              className={shell.textButton}
              onClick={() => open({ lesson: lessons[lesson].id })}
            >
              Results for lesson {lesson + 1}
            </button>
          )}
          <Register
            selected={selected}
            rows={byName}
            survey={survey}
            size={size}
            lesson={lesson}
            filter={filter}
            openLearner={params.get('learner')}
            heading={heading}
            onFilter={(next) => onChoose({ lesson, filter: next })}
            onLearner={(id) => open({ learner: id })}
            onResults={(i) => {
              onChoose({ lesson: i, filter })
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
  const name = (item: HomeCourse) => {
    const note = courseNote(item, courses)
    return note ? `${item.title} (${note})` : item.title
  }
  if (courses.length < 2) return <p className={`${css.course} ${shell.strong}`}>{name(course)}</p>
  return (
    <div className={`${css.course} ${css.picker}`}>
      <span aria-hidden="true">{name(course)}</span>
      <Icon name="down" />
      <select aria-label="Course" value={course.id} onChange={(event) => homeStore.choose(event.target.value)}>
        {courses.map((item) => (
          <option key={item.id} value={item.id}>
            {name(item)}
          </option>
        ))}
      </select>
    </div>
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
        <Link className={shell.primary} href="/instructor/questions">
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

/** Before anyone joins: the lessons in order, where the class will be drawn. */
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
