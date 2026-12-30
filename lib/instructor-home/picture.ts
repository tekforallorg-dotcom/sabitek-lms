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

export const columnGap = (pitch: number): number => (pitch > 30 ? 5 : pitch > 16 ? 3 : pitch > 12 ? 2 : 1)

/** The stretch of lessons that is drawn: the whole course, or one window of a long one. */
export interface Span {
  from: number
  to: number
}

/** The line the opening is drawn with (`.opening path` in home.module.css). */
const OPENING_LINE = 3
/** Its two sides and some white between them. Under this a U is only a red bar. */
export const NARROWEST_OPENING = 8
/** So that one person among 400, a row one pixel high, can be seen at all. */
const SHORTEST_OPENING = 6

export interface OpeningBox {
  y: number
  height: number
  /** Where the lesson's number goes: in the opening, or outside when it is too small. */
  label: 'inside' | 'above' | 'below'
}

/**
 * The opening stands around the people whose place is this lesson, and nobody
 * else: exactly their rows. They are together, because the rows are sorted by
 * place, right under everyone who is past it. Nobody there: no opening.
 */
export function openingAt(rows: HomeLearner[], lesson: number, { pitch, row }: PictureSize): OpeningBox | null {
  const waiting = rows.filter((learner) => learner.next === lesson).length
  if (lesson < 0 || waiting === 0) return null
  const past = rows.filter((learner) => learner.next < 0 || learner.next > lesson).length
  const y = past * row
  const height = Math.max(waiting * row, SHORTEST_OPENING)
  const wide = pitch - columnGap(pitch) >= 26
  return {
    y,
    height,
    // Under a wide opening its own column is blank, so the number hides nothing
    // there. A narrow one would lay it over its neighbours' strokes either way,
    // and has it on top, where there is room.
    label: wide ? (height >= 24 ? 'inside' : 'below') : y >= 20 ? 'above' : 'below',
  }
}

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
  { from, to }: Span,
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

  for (let c = from; c < to; c++) {
    let start = 0
    for (let r = 0; r <= rows.length; r++) {
      const filled = r < rows.length && rows[r].states[c] === 'd'
      // Rows that touch are joined into one rectangle down the column.
      const joins = r > start && stroke === row && filled && side[r] === side[start]
      if (joins) continue
      if (r > start) {
        done[side[start]] += rect((c - from) * pitch, start * row + top, width, (r - start) * row - (row - stroke))
        start = r
      }
      if (!filled) start = r + 1
    }
  }

  const tick = Math.max(2, Math.min(14, width * 0.2))
  rows.forEach((learner, r) => {
    const { next, states } = learner
    const first = Math.max(next, from)
    if (next >= 0 && first < to && row >= 3) {
      ahead += `M${round((first - from) * pitch)} ${r * row + row / 2}H${round((to - from) * pitch - (pitch - width))}`
    }
    // One tick, at the learner's place. An older gap further on is marked in
    // their own row of the register.
    if (next >= from && next < to && states[next] === 'r') {
      retry[side[r]] += rect((next - from) * pitch + Math.min(8, width * 0.14), r * row + top, tick, stroke)
    }
  })

  return { width: (to - from) * pitch - (pitch - width), height: rows.length * row, done, retry, ahead }
}

/** One learner's own strokes, drawn over the faded class while pointed at. */
export function drawRow(learner: HomeLearner, index: number, { from, to }: Span, { pitch, row }: PictureSize): string {
  const width = pitch - columnGap(pitch)
  const height = Math.max(3, row >= 8 ? 4 : row * 0.6)
  let path = ''
  for (let c = from; c < to; c++) {
    if (learner.states[c] === 'd') path += rect((c - from) * pitch, index * row + row / 2 - height / 2, width, height)
  }
  return path
}

/** The red opening: a square-bottomed U whose outer edge is exactly this box. */
export function drawOpening(width: number, height: number): string {
  const inner = round(width - OPENING_LINE)
  const bottom = round(height - OPENING_LINE / 2)
  const corner = round(Math.min(3, inner / 2, bottom))
  const floor = round(inner - 2 * corner)
  return (
    `M${OPENING_LINE / 2} 0v${round(bottom - corner)}q0 ${corner} ${corner} ${corner}` +
    `h${floor}q${corner} 0 ${corner} ${-corner}v${round(corner - bottom)}`
  )
}
