/**
 * A course cover and its small copy.
 *
 * A cover in `course-covers/sized/` has a small WebP picture stored next to it,
 * at the same address with `.small.webp` after it. The address says so by itself,
 * so nothing has to be looked up, and a cover from before this (or one whose
 * small copy could not be made) is loaded as it is.
 *
 * Supabase can also resize a picture as it is asked for, but only on a paid plan.
 */
export const COVERS = 'course-covers'
export const SIZED_COVERS = `${COVERS}/sized`
export const SMALL_ENDING = '.small.webp'

/** The longer side of the small copy, in pixels. Sharp on a phone, where a card is as wide as the screen. */
export const SMALL_SIDE = 960
export const SMALL_QUALITY = 0.78

/** The small copy is used for a picture up to this wide, a wider one gets the original. */
const SMALL_UP_TO = 1200

export const MAX_COVER_MB = 10

/** The address to load for a picture this wide, in real pixels. */
export function coverAddress(address: string, width: number): string {
  const sized = address.includes(`/course-materials/${SIZED_COVERS}/`) && !/[?#]/.test(address)
  return sized && width <= SMALL_UP_TO && !address.endsWith(SMALL_ENDING) ? address + SMALL_ENDING : address
}

/** Never larger than the picture itself. */
export function smallSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(1, SMALL_SIDE / Math.max(width, height))
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) }
}

/**
 * The small copy, made in the browser. Null when this browser cannot make one,
 * or when it would save nothing: the original is then used everywhere.
 */
export async function makeSmallCover(file: Blob): Promise<Blob | null> {
  try {
    const picture = await createImageBitmap(file)
    const canvas = document.createElement('canvas')
    Object.assign(canvas, smallSize(picture.width, picture.height))
    canvas.getContext('2d')!.drawImage(picture, 0, 0, canvas.width, canvas.height)
    picture.close()
    const small = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/webp', SMALL_QUALITY))
    // A browser that cannot write WebP hands back a PNG.
    return small?.type === 'image/webp' && small.size < file.size ? small : null
  } catch {
    return null
  }
}
