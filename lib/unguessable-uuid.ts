import { unguessableName } from '@/lib/upload-name'

/**
 * A random id in the form the server expects (a UUID), from the browser's own
 * generator. Used for a pupil's key in an upload and for an attempt at a new
 * password. Works on older phones that have no `crypto.randomUUID`.
 */
export function unguessableUuid(): string {
  const id = unguessableName()
  if (id.includes('-')) return id
  // Older phones give 32 hex characters: lay them out as a version-4 UUID.
  const hex = `${id.slice(0, 12)}4${id.slice(13, 16)}8${id.slice(17)}`
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}
