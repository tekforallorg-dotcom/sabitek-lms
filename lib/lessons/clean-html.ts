import createDOMPurify from 'dompurify'

/**
 * Lesson text is HTML that somebody else wrote, shown to pupils who are signed
 * in. It is cleaned every time it is shown, so lessons saved before this
 * existed are covered too and nothing in the database has to change.
 *
 * What is kept is what the lesson editor can make (components/editor), plus the
 * plain tags that come with text pasted from Word or a web page.
 */
const TAGS = [
  'p', 'br', 'hr', 'div', 'span', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote',
  'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'del', 'ins', 'mark', 'small', 'sub', 'sup', 'abbr', 'cite', 'q',
  'ul', 'ol', 'li', 'dl', 'dt', 'dd', 'a', 'img', 'figure', 'figcaption', 'pre', 'code', 'kbd', 'samp', 'var',
  'table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'details', 'summary',
]
const ATTRIBUTES = [
  'href', 'src', 'alt', 'title', 'style', 'class', 'id', 'target', 'rel', 'width', 'height', 'loading',
  'colspan', 'rowspan', 'colwidth', 'align', 'valign', 'span', 'scope', 'start', 'type', 'value', 'open', 'lang', 'dir',
  'data-callout', 'data-color', 'data-colwidth',
]

/**
 * The classes the editor writes. Any other could be one of the site's own, and
 * "fixed inset-0" is all it takes to lay a false sign-in box over the page.
 */
const CLASSES = /^(img-(left|center|right|full)|lesson-(columns|column|cta)|language-[\w-]+|text-blue-500|underline|hover:text-blue-600)$/

/** Colour, size and alignment. Not position, and nothing that loads a file. */
const STYLES =
  /^(color|background-color|background|font-(size|family|weight|style|variant)|text-(align|decoration|indent|transform)|line-height|letter-spacing|vertical-align|white-space|list-style-type|float|clear|(min-|max-)?(width|height)|margin(-\w+)?|padding(-\w+)?|border(-[\w-]+)?)$/
const UNSAFE_VALUE = /[\\<>@]|url\s*\(|image|expression|javascript|calc|var\s*\(/i
/** A negative margin pulls text over what is around it. Word indents the first line of a list that way, which is harmless. */
const NEGATIVE = /(^|[\s,(])-[\d.]/

function cleanStyle(style: string): string {
  return style
    .split(';')
    .map((rule) => rule.trim())
    .filter((rule) => {
      const at = rule.indexOf(':')
      if (at === -1) return false
      const name = rule.slice(0, at).trim().toLowerCase()
      const value = rule.slice(at + 1)
      return STYLES.test(name) && !UNSAFE_VALUE.test(rule) && (name === 'text-indent' || !NEGATIVE.test(value))
    })
    .join('; ')
}

let purifier: ReturnType<typeof createDOMPurify> | null = null

function getPurifier() {
  if (purifier) return purifier
  // Its own copy: the hooks below must not apply to the editor's paste cleaning.
  const made = createDOMPurify(window)
  made.addHook('uponSanitizeAttribute', (_node, attribute) => {
    if (attribute.attrName === 'class') {
      attribute.attrValue = attribute.attrValue.split(/\s+/).filter((name) => CLASSES.test(name)).join(' ')
      if (!attribute.attrValue) attribute.keepAttr = false
    }
    if (attribute.attrName === 'style') {
      attribute.attrValue = cleanStyle(attribute.attrValue)
      if (!attribute.attrValue) attribute.keepAttr = false
    }
  })
  made.addHook('afterSanitizeAttributes', (node) => {
    // A page opened from a lesson must not be able to steer the tab it came from.
    if (node.tagName === 'A' && node.hasAttribute('target')) {
      node.setAttribute('target', '_blank')
      node.setAttribute('rel', 'noopener noreferrer')
    }
  })
  purifier = made
  return made
}

/** Lesson HTML with everything that could run, cover the page or send something taken out. */
export function cleanLessonHtml(html: string | null | undefined): string {
  // The cleaner needs a browser. Without one there is no way to tell what is safe, so nothing is shown.
  if (!html || typeof window === 'undefined') return ''
  const cleaner = getPurifier()
  if (!cleaner.isSupported) return ''
  return cleaner.sanitize(html, {
    ALLOWED_TAGS: TAGS,
    ALLOWED_ATTR: ATTRIBUTES,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: true,
  })
}
