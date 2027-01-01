/** Every picture costs somebody here. */
export function slowLine(): boolean {
  const line = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection
  return !!line?.saveData || /2g$/.test(line?.effectiveType ?? '')
}
