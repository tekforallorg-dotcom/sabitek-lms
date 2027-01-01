/**
 * Low-data mode: each picture of a lesson becomes a button that fetches it.
 * Works on lesson HTML that has been cleaned already (see clean-html.ts), in a
 * document that is never shown, so nothing is fetched here.
 */
export function holdPictures(cleanHtml: string): string {
  const page = new DOMParser().parseFromString(cleanHtml, 'text/html')
  for (const img of Array.from(page.querySelectorAll('img[src]'))) {
    const button = page.createElement('button')
    button.type = 'button'
    button.className = 'lesson-picture-held'
    button.dataset.picture = img.outerHTML
    const about = img.getAttribute('alt')?.trim() || img.getAttribute('title')?.trim()
    button.textContent = about ? `Show picture: ${about}` : 'Show picture'
    img.replaceWith(button)
  }
  return page.body.innerHTML
}

/** Puts back the picture this button stands for. False when it is not such a button. */
export function showPicture(target: Element): boolean {
  const button = target.closest<HTMLElement>('button.lesson-picture-held')
  const picture = button?.dataset.picture
  if (!button || !picture) return false
  button.outerHTML = picture
  return true
}
