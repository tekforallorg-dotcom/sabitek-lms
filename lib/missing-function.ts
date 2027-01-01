/** The database does not have this function: the migration that adds it has not been run there yet. */
export const isMissingFunction = (error: { code?: string } | null): boolean =>
  error?.code === 'PGRST202' || error?.code === '42883'
