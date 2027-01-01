import type { Facts } from '@/adaptive/blocks/facts.server'

export interface ProgrammeRow {
  id: string
  name: string
  start: string | null
  end: string | null
  missing: ('courses' | 'cohort')[]
}
const SHOWN = 5

export async function load(facts: Facts): Promise<{ rows: ProgrammeRow[]; more: number }> {
  facts.must('managePrograms')
  const running = (await facts.summary()).programmes.filter(({ status }) => status !== 'completed')
  return {
    rows: running.slice(0, SHOWN).map(({ id, name, start, end, has_courses, has_cohort }) => ({
      id, name, start, end,
      missing: [...(has_courses ? [] : (['courses'] as const)), ...(has_cohort ? [] : (['cohort'] as const))],
    })),
    more: Math.max(0, running.length - SHOWN),
  }
}
