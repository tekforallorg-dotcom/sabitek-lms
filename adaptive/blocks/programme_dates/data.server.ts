import type { Facts } from '@/adaptive/blocks/facts.server'

export interface ProgrammeRow {
  id: string
  name: string
  start: string | null
  end: string | null
  missing: ('courses' | 'cohort')[]
}

export async function load(facts: Facts): Promise<{ rows: ProgrammeRow[]; more: number }> {
  const [programs, courses, cohorts] = await Promise.all([facts.programs(), facts.courses(), facts.cohorts()])
  const rows = programs
    .filter(({ status }) => status !== 'completed')
    .map(({ id, name, start_date, end_date }): ProgrammeRow => ({
      id, name, start: start_date, end: end_date,
      missing: [
        ...(courses.some(({ program_id }) => program_id === id) ? [] : (['courses'] as const)),
        ...(cohorts.some(({ program_id }) => program_id === id) ? [] : (['cohort'] as const)),
      ],
    }))
    .sort((a, b) => (a.end ?? '9').localeCompare(b.end ?? '9') || a.name.localeCompare(b.name))
  return { rows: rows.slice(0, 5), more: Math.max(0, rows.length - 5) }
}
