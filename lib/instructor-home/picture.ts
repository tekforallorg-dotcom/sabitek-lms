import type { HomeLearner } from './types'

/**
 * The class shape as SVG paths: one thin row per learner, one column per
 * lesson, dark where the lesson is done. Plain rectangles gathered into a few
 * paths, so 400 learners by 24 lessons is five elements, not ten thousand.
 */

export interface PictureSize {
  /** Width of one lesson column including its gap. */
  pitch: number
  /** Height of one learner's row. */
  row: number
}

export const rowHeight = (learners: number): number =>
  learners <= 6 ? 16 : learners <= 16 ? 10 : learners <= 60 ? 5 : learners <= 120 ? 3 : learners <= 200 ? 2 : 1

export const columnGap = (pitch: number): number => (pitch > 30 ? 5 : pitch > 16 ? 3 : pitch > 9 ? 2 : 1)

const round = (n: number) => Math.round(n * 100) / 100
const rect = (x: number, y: number, w: number, h: number) =>
  `M${round(x)} ${round(y)}h${round(w)}v${round(h)}h${round(-w)}z`

export interface Picture {
  width: number
  height: number
  /** Dark strokes, for learners the filter keeps and for the rest. */
  done: { kept: string; rest: string }
  /** Amber ticks where a quiz needs another try. */
  retry: { kept: string; rest: string }
  /** Hairlines for lessons still ahead. */
  ahead: string
}

export function drawClass(
  rows: HomeLearner[],
  lessons: number,
  { pitch, row }: PictureSize,
  keep: (learner: HomeLearner) => boolean
): Picture {
  const width = pitch - columnGap(pitch)
  // At one or two pixels a row the strokes touch and the class reads as a mass.
  const stroke = row >= 8 ? 4 : row >= 5 ? 3 : row >= 3 ? 2 : row
  const top = Math.floor((row - stroke) / 2)
  const done = { kept: '', rest: '' }
  const retry = { kept: '', rest: '' }
  let ahead = ''

  const side = rows.map((learner) => (keep(learner) ? 'kept' : 'rest') as 'kept' | 'rest')

  for (let c = 0; c < lessons; c++) {
    let from = 0
    for (let r = 0; r <= rows.length; r++) {
      const filled = r < rows.length && rows[r].states[c] === 'd'
      // Rows that touch are joined into one rectangle down the column.
      const joins = r > from && stroke === row && filled && side[r] === side[from]
      if (joins) continue
      if (r > from) {
        done[side[from]] += rect(c * pitch, from * row + top, width, (r - from) * row - (row - stroke))
        from = r
      }
      if (!filled) from = r + 1
    }
  }

  const tick = Math.max(2, Math.min(14, width * 0.2))
  rows.forEach((learner, r) => {
    const { next, states } = learner
    if (next >= 0 && row >= 3) ahead += `M${round(next * pitch)} ${r * row + row / 2}H${round(lessons * pitch - (pitch - width))}`
    // One tick, at the learner's place. An older gap further on is marked in
    // their own row of the register.
    if (next >= 0 && states[next] === 'r') {
      retry[side[r]] += rect(next * pitch + Math.min(8, width * 0.14), r * row + top, tick, stroke)
    }
  })

  return { width: lessons * pitch - (pitch - width), height: rows.length * row, done, retry, ahead }
}

/** One learner's own strokes, drawn over the faded class while pointed at. */
export function drawRow(learner: HomeLearner, index: number, { pitch, row }: PictureSize): string {
  const width = pitch - columnGap(pitch)
  const height = Math.max(3, row >= 8 ? 4 : row * 0.6)
  let path = ''
  for (let c = 0; c < learner.states.length; c++) {
    if (learner.states[c] === 'd') path += rect(c * pitch, index * row + row / 2 - height / 2, width, height)
  }
  return path
}

/** The red opening: a square-bottomed U around the rows waiting at one lesson. */
export function drawOpening(x: number, y: number, width: number, height: number): string {
  const left = round(x + 1.5)
  const inner = round(width - 3)
  return `M${left} ${y}v${height - 3}q0 3 3 3h${round(inner - 6)}q3 0 3 -3v${-(height - 3)}`
}
