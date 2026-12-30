import { NARROWEST_OPENING, columnGap, type Span } from '@/lib/instructor-home/picture'
import { lessonWindows } from '@/lib/instructor-home/states'

/**
 * The widths the shape and the register share, so a lesson's column in one
 * stands exactly over its column in the other.
 */
export interface Measure {
  /** Under this width a learner's row becomes a name, a next step and a line. */
  narrow: boolean
  name: number
  next: number
  last: number
  /** Column width in the shape. */
  pitch: number
  /** Column width in the register. The same, unless the course is long. */
  column: number
  /** The groups of lesson columns shown one at a time, where they cannot all be. */
  windows: Span[]
  /**
   * The shape shows one window too. Only where a column of the whole course
   * would be narrower than the opening; the whole shape stays wherever it fits.
   */
  shapeInWindows: boolean
}

export const WIDEST_COLUMN = 81
const NARROWEST_COLUMN = 26
const MOST_COLUMNS = 14

const widest = (windows: Span[]) => Math.max(1, ...windows.map(({ from, to }) => to - from))
const fits = (pitch: number) => pitch - columnGap(pitch) >= NARROWEST_OPENING

export function measure(width: number, modules: (string | null)[]): Measure {
  const lessons = Math.max(1, modules.length)
  if (width < 560) {
    const whole = Math.min(WIDEST_COLUMN, width / lessons)
    const shapeInWindows = !fits(whole)
    const windows = shapeInWindows
      ? lessonWindows(modules, Math.min(MOST_COLUMNS, Math.floor(width / NARROWEST_COLUMN)))
      : [{ from: 0, to: modules.length }]
    return {
      narrow: true,
      name: 0,
      next: 0,
      last: 0,
      pitch: shapeInWindows ? Math.min(WIDEST_COLUMN, width / widest(windows)) : whole,
      column: 0,
      windows,
      shapeInWindows,
    }
  }
  const roomy = width >= 860
  const name = roomy ? 208 : 156
  const next = roomy ? 150 : 124
  const last = roomy ? 128 : 0
  const room = width - name - next - last
  const windows = lessonWindows(modules, Math.min(MOST_COLUMNS, Math.floor(room / NARROWEST_COLUMN)))
  const column = Math.min(WIDEST_COLUMN, Math.floor(room / widest(windows)))
  const whole = Math.min(WIDEST_COLUMN, room / lessons)
  const shapeInWindows = !fits(whole)
  return {
    narrow: false,
    name,
    next,
    last,
    pitch: shapeInWindows ? column : whole > 12 ? Math.floor(whole) : whole,
    column,
    windows,
    shapeInWindows,
  }
}
