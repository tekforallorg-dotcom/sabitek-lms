/**
 * A name for an uploaded file that cannot be guessed.
 *
 * The course-materials bucket is public: a file is served to anyone who has
 * its exact address, and nobody can list the bucket. The name is therefore
 * what keeps a course file from a stranger, so it comes from the browser's
 * cryptographic generator, never from Math.random() or the clock.
 */
export function unguessableName(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  // Older phones (Chrome before 92, Safari before 15.4) have no randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}
