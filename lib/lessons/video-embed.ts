/**
 * What an instructor saved as a lesson's video, read down to a service and an
 * id. Lessons hold links and, from older ones, whole pasted <iframe> tags.
 * Nothing of what was saved is ever put in the page: the player's address is
 * built here, from an id that can only be an id.
 */

export interface VideoEmbed {
  service: 'YouTube' | 'Vimeo'
  /** The player's address, for a frame. Starts playing: it is mounted when somebody presses Play. */
  src: string
  /** The video's own page. */
  page: string
}

const YOUTUBE_HOSTS = ['youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtube-nocookie.com']
const VIMEO_HOSTS = ['vimeo.com', 'player.vimeo.com']

/** A web address (http or https), or null. Keeps `javascript:` and the like out of links and frames. */
export function webAddress(value: string | null | undefined): string | null {
  const text = value?.trim()
  if (!text) return null
  try {
    // "youtube.com/watch?v=..." is how people type it; "//host" is how embed codes write it.
    const url = new URL(text.startsWith('//') ? `https:${text}` : /^[\w-]+(\.[\w-]+)+([/?#]|$)/.test(text) ? `https://${text}` : text)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/** The address inside a pasted embed code, or the text itself when it is not one. */
function addressIn(saved: string): string {
  if (!/<iframe/i.test(saved)) return saved
  const src = saved.match(/<iframe[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i)
  return (src?.[1] ?? src?.[2] ?? '').replace(/&amp;/g, '&')
}

/** "90", "90s" or "1m30s", as seconds. */
function seconds(value: string | null): number {
  const [, h, m, s] = value?.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/) ?? []
  return Number(h ?? 0) * 3600 + Number(m ?? 0) * 60 + Number(s ?? 0)
}

/** The link to offer when there is no player for it. Null when it is not a link at all. */
export function videoLink(saved: string | null | undefined): string | null {
  return webAddress(addressIn(saved ?? ''))
}

export function videoEmbed(saved: string | null | undefined): VideoEmbed | null {
  const link = videoLink(saved)
  if (!link) return null
  const url = new URL(link)
  const host = url.hostname.replace(/^www\./, '')
  const path = url.pathname.split('/').filter(Boolean)

  if (host === 'youtu.be' || YOUTUBE_HOSTS.includes(host)) {
    const id =
      host === 'youtu.be' ? path[0] : ['embed', 'shorts', 'live', 'v'].includes(path[0]) ? path[1] : url.searchParams.get('v')
    // "videoseries" is the right length, and means a playlist.
    if (!id || !/^[\w-]{11}$/.test(id) || id === 'videoseries') return null
    const start = seconds(url.searchParams.get('start') ?? url.searchParams.get('t'))
    return {
      service: 'YouTube',
      src: `https://www.youtube.com/embed/${id}?autoplay=1${start ? `&start=${start}` : ''}`,
      page: `https://www.youtube.com/watch?v=${id}${start ? `&t=${start}s` : ''}`,
    }
  }

  if (VIMEO_HOSTS.includes(host)) {
    const at = path.findIndex((part) => /^\d+$/.test(part))
    if (at === -1) return null
    // An unlisted video has a second code: vimeo.com/123/abc, or ?h=abc on the player.
    const code = [path[at + 1], url.searchParams.get('h')].find((part) => part && /^[a-z0-9]+$/i.test(part))
    return {
      service: 'Vimeo',
      src: `https://player.vimeo.com/video/${path[at]}?autoplay=1${code ? `&h=${code}` : ''}`,
      page: `https://vimeo.com/${path[at]}${code ? `/${code}` : ''}`,
    }
  }

  return null
}
