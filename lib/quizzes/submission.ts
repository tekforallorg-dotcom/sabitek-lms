import { unguessableName } from '@/lib/upload-name'

/**
 * One id for one set of answers. Sending the same answers again, because the
 * line dropped or the reply never came, sends the same id, and the server saves
 * one attempt. Different answers, or a new go at the quiz, get a new one.
 */
export function createSubmissions() {
  let last: { of: string; id: string } | null = null
  return {
    idFor(lessonId: string, answers: Record<string, number>): string {
      const of = JSON.stringify([lessonId, Object.entries(answers).sort(([a], [b]) => (a < b ? -1 : 1))])
      if (last?.of !== of) last = { of, id: asUuid(unguessableName()) }
      return last.id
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
