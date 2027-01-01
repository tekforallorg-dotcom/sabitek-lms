'use client'

import { coverAddress } from '@/lib/course-covers'

/**
 * How next/image turns a stored address into the address the browser loads.
 *
 * Images are loaded as stored, not through Vercel's image resizer. The
 * resizer has a monthly allowance on this plan; once it was used up it
 * answered 402 and course covers showed as broken (seen on production on
 * 2026-12-17). An image that always loads beats a smaller one that sometimes
 * does not. A course cover has its small copy stored with it instead
 * (lib/course-covers.ts), which is loaded wherever it is large enough.
 *
 * The resizer also did a second job: it refused any address outside the
 * allowed hosts, so a browser was never sent to a host someone had typed into
 * their profile. That check is kept here. An address outside the list loads a
 * blank image instead, exactly as it showed nothing before.
 */

/** Hosts an image may be loaded from. Keep in step with next.config.ts. */
export const IMAGE_HOSTS: ReadonlyArray<{ hostname: string; pathPrefix?: string }> = [
  { hostname: 'jlylhwytecmhpaekffws.supabase.co', pathPrefix: '/storage/v1/object/' },
  { hostname: 'lh3.googleusercontent.com' },
  { hostname: 'avatars.githubusercontent.com' },
]

/** A 1x1 transparent image. */
export const BLANK_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'

/** Only these may appear in an address: printable ASCII without space or backslash. */
const PLAIN_ADDRESS = /^[\x21-\x5b\x5d-\x7e]+$/

/** A file of this site: one leading slash, then anything that is not a second slash. */
const OWN_FILE = /^\/(?!\/)/

/**
 * The address to load for a stored image, or null when it may not be loaded.
 *
 * Browsers quietly drop tabs and line breaks from an address and read a
 * backslash as a slash, so "/<tab>/host" would leave this site; and a space
 * inside an address, or a comma at its end, would start a second entry in the
 * image's srcset. So an address with anything but plain printable characters,
 * or one ending in a comma, is refused outright, and an outside address is
 * returned in its normalised form.
 */
export function resolveImage(src: string): string | null {
  if (typeof src !== 'string' || !PLAIN_ADDRESS.test(src) || src.endsWith(',')) return null

  if (src.startsWith('/')) return OWN_FILE.test(src) ? src : null

  let url: URL
  try {
    url = new URL(src)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return null
  const allowed = IMAGE_HOSTS.some(
    (host) => url.hostname === host.hostname && (!host.pathPrefix || url.pathname.startsWith(host.pathPrefix))
  )
  return allowed && !url.href.endsWith(',') ? url.href : null
}

export function isAllowedImage(src: string): boolean {
  return resolveImage(src) !== null
}

export default function imageLoader({ src, width }: { src: string; width: number; quality?: number }): string {
  const address = resolveImage(src)
  return address ? coverAddress(address, width) : BLANK_IMAGE
}
