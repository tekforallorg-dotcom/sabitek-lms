import { unguessableName } from '@/lib/upload-name'

/**
 * One id for one set of answers to one version of a quiz. Sending the same
 * answers again, because the line dropped or the reply never came, sends the
 * same id, and the server saves one attempt. Different answers, or a new go at
 * the quiz, get a new one.
 */
export function createSubmissions() {
  let last: { of: string; id: string } | null = null
  const mark = (lessonId: string, version: string, answers: Record<string, number>) =>
    JSON.stringify([lessonId, version, Object.entries(answers).sort(([a], [b]) => (a < b ? -1 : 1))])
  return {
    idFor(lessonId: string, version: string, answers: Record<string, number>): string {
      const of = mark(lessonId, version, answers)
      if (last?.of !== of) last = { of, id: asUuid(unguessableName()) }
      return last.id
    },
    /** These answers were sent before, under this id, and the page has been opened again since. */
    resume(lessonId: string, version: string, answers: Record<string, number>, id: string) {
      last = { of: mark(lessonId, version, answers), id }
    },
    /** The result is in: the next attempt is a new one, even with the same answers. */
    finished() {
      last = null
    },
  }
}

/** Older browsers give 32 characters without the dashes. */
function asUuid(name: string): string {
  return name.replace(/^(\w{8})(\w{4})(\w{4})(\w{4})(\w{12})$/, '$1-$2-$3-$4-$5')
}
