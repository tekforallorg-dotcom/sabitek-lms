import shell from '@/components/shell/shell.module.css'
import { shortDate } from '@/lib/instructor-home/dates'
import type { HomeChange, HomeSelected } from '@/lib/instructor-home/types'
import css from './home.module.css'

export function changeInWords(change: HomeChange, words: HomeSelected['words']): string {
  switch (change.kind) {
    case 'joined':
      return change.count === 1 ? `${change.name} joined.` : `${change.count} ${words.many} joined.`
    case 'finished':
      return `${change.name} finished the course.`
    case 'asked':
      return `${change.name} asked a question about lesson ${change.lesson + 1}. It has no answer yet.`
    case 'completed':
      return change.count === 1
        ? `${change.name} completed lesson ${change.lesson + 1}.`
        : `${change.name} completed ${change.count} lessons, most recently lesson ${change.lesson + 1}.`
  }
}

/** What really happened on this course lately. Nothing happened: nothing is shown. */
export default function RecentChanges({ selected }: { selected: HomeSelected }) {
  if (selected.changes.length === 0) return null
  return (
    <section className={css.changes} aria-labelledby="changes-title">
      <h2 id="changes-title" className={shell.h2}>
        Recent changes
      </h2>
      <ul>
        {selected.changes.map((change, i) => (
          <li key={i}>
            <span>{changeInWords(change, selected.words)}</span>
            <time dateTime={change.at} className={shell.quiet}>
              {shortDate(change.at)}
            </time>
          </li>
        ))}
      </ul>
    </section>
  )
}
