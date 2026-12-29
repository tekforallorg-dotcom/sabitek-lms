import { lessonWindows } from '@/lib/instructor-home/states'

/**
 * The widths the class shape and the register share, so a lesson's column in
 * one stands exactly over its column in the other.
 */
export interface Measure {
  /** Under this width a learner's row becomes a name, a next step and a line. */
  narrow: boolean
  name: number
  next: number
  last: number
  /** Column width in the class shape, which always shows the whole course. */
  pitch: number
  /** Column width in the register. The same, unless the course is long. */
  column: number
  /** The groups of lesson columns the register shows one at a time. */
  windows: { from: number; to: number }[]
}

const WIDEST_COLUMN = 81
const NARROWEST_COLUMN = 26
const MOST_COLUMNS = 14

export function measure(width: number, modules: (string | null)[]): Measure {
  const lessons = Math.max(1, modules.length)
  if (width < 560) {
    return {
      narrow: true,
      name: 0,
      next: 0,
      last: 0,
      pitch: Math.min(WIDEST_COLUMN, width / lessons),
      column: 0,
      windows: [],
    }
  }
  const roomy = width >= 860
  const name = roomy ? 208 : 156
  const next = roomy ? 150 : 124
  const last = roomy ? 128 : 0
  const room = width - name - next - last
  const windows = lessonWindows(modules, Math.min(MOST_COLUMNS, Math.floor(room / NARROWEST_COLUMN)))
  const pitch = Math.min(WIDEST_COLUMN, room / lessons)
  const widest = Math.max(1, ...windows.map(({ from, to }) => to - from))
  return {
    narrow: false,
    name,
    next,
    last,
    pitch: pitch > 12 ? Math.floor(pitch) : pitch,
    column: Math.min(WIDEST_COLUMN, Math.floor(room / widest)),
    windows,
  }
}
