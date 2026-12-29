/**
 * Lets a named button open the SabiBot panel.
 *
 * Most pages show SabiBot's own floating button. Pages in the new shell have a
 * "SabiBot" button in the top bar instead, so there the panel's code is not
 * downloaded until somebody asks for it.
 */
let requests = 0
let taken = 0
let opener: HTMLElement | null = null
const listeners = new Set<() => void>()

/** Fetch the panel's code early, when the pointer or the focus reaches the button. */
export const prepareSabiBot = () => void import('@/components/chat/sabibot').catch(() => {})

export function openSabiBot(from?: HTMLElement | null) {
  opener = from ?? null
  requests++
  listeners.forEach((listener) => listener())
}

/** True once for each press of the button, however often the panel is mounted again. */
export function takeSabiBotRequest(): boolean {
  if (taken === requests) return false
  taken = requests
  return true
}

/** Give the focus back to the button that opened the panel, if one did. */
export function returnFocusFromSabiBot() {
  opener?.focus()
  opener = null
}

export const subscribeToSabiBot = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** How many times the panel has been asked for. Zero: never. */
export const sabiBotRequests = () => requests
export const sabiBotRequestsOnServer = () => 0
