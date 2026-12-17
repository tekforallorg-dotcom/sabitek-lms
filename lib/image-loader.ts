'use client'

/**
 * How next/image turns a stored address into the address the browser loads.
 *
 * Images are loaded as stored, not through Vercel's image resizer. The
 * resizer has a monthly allowance on this plan; once it was used up it
 * answered 402 and course covers showed as broken (seen on production on
 * 2026-12-17). An image that always loads beats a smaller one that sometimes
 * does not.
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

export function isAllowedImage(src: string): boolean {
  // A file of this site.
  if (src.startsWith('/') && !src.startsWith('//') && !src.startsWith('/\\')) return true
  let url: URL
  try {
    url = new URL(src)
  } catch {
    return false
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false
  return IMAGE_HOSTS.some(
    (host) => url.hostname === host.hostname && (!host.pathPrefix || url.pathname.startsWith(host.pathPrefix))
  )
}

export default function imageLoader({ src }: { src: string; width: number; quality?: number }): string {
  return isAllowedImage(src) ? src : BLANK_IMAGE
}
